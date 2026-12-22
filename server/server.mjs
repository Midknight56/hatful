// The Hatful server: it runs the keeper, serves the page, and answers the page's questions.
// Usage: node server/server.mjs [local|bscTestnet]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { loadEnv } from './env.mjs';
import { loadRound, networkOf, roles, root } from './config.mjs';
import { Keeper } from './keeper.mjs';
import { fakeZcash, realZcash } from './zcash-source.mjs';
import { fromZat, giftLeaf, merkleProof, toZat } from '../count/gifts.mjs';

loadEnv();
const net = process.argv[2] || 'local';
const PORT = Number(process.env.PORT || 4880);
const GIFT_SIZES = ['0.0005', '0.001', '0.002']; // practice ZEC. Fixed sizes, so an odd amount cannot point at one giver.
const MATCH_SIZES = ['0.005', '0.01', '0.02'];
const cfg = networkOf(net);
const { chain, zcash, hatfulAbi, tokenAbi } = loadRound(net);

// HATFUL_MIXNET=1 sends every call to BNB Chain through the Nym mixnet. It must start before the
// first call. If one call ever goes around it, the keeper stops (see pass()).
let mixnet = null;
if (process.env.HATFUL_MIXNET === '1') {
  if (/127\.0\.0\.1|localhost/.test(cfg.rpc)) throw new Error('the mixnet cannot reach a chain on this computer');
  mixnet = await (await import('./mixnet.mjs')).startMixnet();
  console.log(`calls to BNB Chain go through the Nym mixnet (tunnel ready after ${mixnet.setupMs} ms)`);
}
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
const who = roles(net, provider);
const hat = new ethers.Contract(chain.hatful, hatfulAbi, provider);
const token = new ethers.Contract(chain.token, tokenAbi, provider);

// HATFUL_TEST_ZCASH=1 swaps the Zcash network for an invented one. Automated tests use it. Nothing else may.
const zc = process.env.HATFUL_TEST_ZCASH === '1' ? fakeZcash(zcash) : realZcash(zcash);
const house = zc.house;
const zOf = Object.fromEntries(zcash.causes.map((c) => [c.wallet, c]));

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const keeper = new Keeper({
  hat, poster: who.poster, counters: who.counters, causes: chain.causes,
  readPayments: zc.readPayments,
  readTip: zc.readTip,
  log,
});

// ---- what happened on BNB Chain, newest first ----
const events = [];
let nextBlock = chain.fromBlock;
async function readEvents() {
  const tip = await provider.getBlockNumber();
  while (nextBlock <= tip) {
    const to = Math.min(tip, nextBlock + 900);
    for (const e of await hat.queryFilter('*', nextBlock, to)) {
      if (!e.fragment) continue;
      const args = {};
      e.fragment.inputs.forEach((inp, i) => { args[inp.name] = typeof e.args[i] === 'bigint' ? e.args[i].toString() : e.args[i]; });
      events.unshift({ name: e.fragment.name, args, tx: e.transactionHash, block: e.blockNumber });
    }
    nextBlock = to + 1;
  }
  events.length = Math.min(events.length, 80);
}

let busy = false;
let lastError = null;
let houseStart = null;
let houseBalance = null;
let chainNow = 0;
let leaked = null;
async function pass() {
  if (busy || leaked) return;
  busy = true;
  try {
    if (mixnet && mixnet.bypasses().length) {
      leaked = [...new Set(mixnet.bypasses().map((c) => c.host))].join(', ');
      throw new Error(`a call went around the mixnet (to ${leaked}). The keeper has stopped.`);
    }
    await keeper.tick();
    await readEvents();
    chainNow = (await provider.getBlock('latest')).timestamp;
    if (house) {
      houseBalance = Number(await house.balance());
      houseStart ??= houseBalance;
    }
    lastError = null;
  } catch (e) {
    lastError = e.shortMessage || e.message;
    log('pass failed:', lastError);
  } finally {
    busy = false;
  }
}

// ---- answers for the page ----
function roundView() {
  // The house keeps half of its practice coins for later visitors.
  const canGive = house !== null && houseBalance !== null && houseBalance > houseStart / 2;
  return {
    network: net, testMode: zc.test, localChain: net === 'local' || net === 'test', chainId: cfg.chainId, explorer: cfg.explorer, hatful: chain.hatful, token: chain.token,
    // What a visitor's own BNB Chain wallet needs to know about this chain.
    chain: { chainId: cfg.chainId, name: cfg.label, rpc: process.env.HATFUL_PUBLIC_RPC || cfg.rpc, coin: cfg.coin, explorer: cfg.explorer, practice: true, now: chainNow },
    mixnet: mixnet ? { on: true, tunnelReadyMs: mixnet.setupMs } : { on: false },
    zcash: { network: zcash.network, tip: keeper.state.tip },
    rules: keeper.fixed && { challengeSeconds: keeper.fixed.window, closeHeight: keeper.fixed.closeHeight, postDeadline: keeper.fixed.postDeadline, bond: ethers.formatEther(keeper.fixed.bond) },
    causes: keeper.state.causes.map(({ leaves, ...c }) => ({ ...c, address: zOf[c.wallet].address, key: zOf[c.wallet].key })),
    events: events.slice(0, 40),
    house: { giftSizes: GIFT_SIZES, matchSizes: MATCH_SIZES, canGive, balance: houseBalance },
    updatedAt: keeper.state.updatedAt, problem: lastError,
  };
}

const lastUse = { gift: 0, match: 0, payout: 0 };
function slowDown(kind, seconds) {
  const now = Date.now();
  if (now - lastUse[kind] < seconds * 1000) throw Object.assign(new Error(`please wait ${seconds} seconds between two tries`), { status: 429 });
  lastUse[kind] = now;
}
const causeById = (id) => {
  const c = chain.causes.find((x) => x.id === Number(id));
  if (!c) throw Object.assign(new Error('no such cause'), { status: 404 });
  return c;
};

async function houseGift({ cause, size }) {
  if (!house) throw Object.assign(new Error('this server has no house wallet'), { status: 503 });
  if (!GIFT_SIZES.includes(size)) throw Object.assign(new Error('pick one of the gift sizes'), { status: 400 });
  if (!roundView().house.canGive) throw Object.assign(new Error('the house keeps the rest of its practice coins for later visitors'), { status: 429 });
  const c = causeById(cause);
  slowDown('gift', 10);
  const txid = await house.sendHidden(zOf[c.wallet].address, size, 'hatful gift');
  log(`house gift ${size} to cause ${c.id}: ${txid}`);
  pass();
  return { txid };
}

async function houseMatch({ cause, amount }) {
  if (!MATCH_SIZES.includes(amount)) throw Object.assign(new Error('pick one of the match sizes'), { status: 400 });
  const c = causeById(cause);
  slowDown('match', 5);
  const zat = toZat(amount);
  let receipt;
  try {
    await (await token.connect(who.sponsor).mint(who.sponsor.address, zat)).wait();
    await (await token.connect(who.sponsor).approve(chain.hatful, zat)).wait();
    receipt = await (await hat.connect(who.sponsor).lockMatch(c.id, zat)).wait();
  } catch (e) {
    who.sponsor.reset();
    throw e;
  }
  log(`house match ${amount} for cause ${c.id}: ${receipt.hash}`);
  pass();
  return { tx: receipt.hash };
}

// A cause moves its payout with a text signed in its Zcash wallet. The contract checks the
// signature by itself. This server only carries the signed text to the chain and pays the fee,
// so the cause needs no BNB and no BNB wallet.
async function payoutText({ cause, to }) {
  const c = causeById(cause);
  if (!ethers.isAddress(to)) throw Object.assign(new Error('that is not a BNB Chain address'), { status: 400 });
  return { text: await hat.payoutMessage(c.id, to) };
}

async function movePayout({ cause, to, signature }) {
  const c = causeById(cause);
  if (!ethers.isAddress(to)) throw Object.assign(new Error('that is not a BNB Chain address'), { status: 400 });
  const sig = String(signature || '').startsWith('0x') ? signature : '0x' + signature;
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw Object.assign(new Error('that is not a wallet signature'), { status: 400 });
  slowDown('payout', 3);
  try {
    const receipt = await (await hat.connect(who.poster).setPayoutWithZcashSignature(c.id, to, sig)).wait();
    log(`cause ${c.id} moved its payout with a Zcash wallet signature: ${receipt.hash}`);
    pass();
    return { tx: receipt.hash, payout: ethers.getAddress(to) };
  } catch (e) {
    who.poster.reset(); // a refused send must not shift the numbering of the next one
    const why = e.reason || e.revert?.args?.[0] || e.shortMessage || e.message;
    throw Object.assign(new Error('BNB Chain refused it: ' + why), { status: 400 });
  }
}

async function proofOf({ cause, txid, index }) {
  const c = keeper.state.causes.find((x) => x.id === Number(cause));
  const g = c?.seen.list.find((x) => x.txid === String(txid).toLowerCase() && x.index === Number(index ?? x.index));
  if (!g) throw Object.assign(new Error('the counter has not seen this gift in a block'), { status: 404 });
  const gift = { txid: g.txid, index: g.index, zat: BigInt(g.zat) };
  const proof = merkleProof(c.leaves, giftLeaf(gift)) ?? [];
  // Ask BNB Chain itself. The answer is true only when the gift is inside the last accepted count.
  const counted = c.seen.root === c.chain.giftsRoot && await hat.giftCounted(c.id, '0x' + g.txid, g.index, gift.zat, proof);
  return { txid: g.txid, index: g.index, zec: fromZat(gift.zat), height: g.height, proof, countedOnBnbChain: counted, acceptedCountHeight: c.chain.lastHeight };
}

// ---- http ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
const webRoot = root('web');

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 2000) throw Object.assign(new Error('too much data'), { status: 413 });
  }
  return text ? JSON.parse(text) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/round' && req.method === 'GET') return sendJson(res, 200, roundView());
    if (url.pathname === '/api/proof' && req.method === 'GET') return sendJson(res, 200, await proofOf(Object.fromEntries(url.searchParams)));
    if (url.pathname === '/api/house-gift' && req.method === 'POST') return sendJson(res, 200, await houseGift(await readBody(req)));
    if (url.pathname === '/api/house-match' && req.method === 'POST') return sendJson(res, 200, await houseMatch(await readBody(req)));
    if (url.pathname === '/api/payout-text' && req.method === 'GET') return sendJson(res, 200, await payoutText(Object.fromEntries(url.searchParams)));
    if (url.pathname === '/api/move-payout' && req.method === 'POST') return sendJson(res, 200, await movePayout(await readBody(req)));
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'no such question' });
    const file = path.join(webRoot, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.shortMessage || e.message });
  }
});

await pass();
setInterval(pass, Number(process.env.PASS_SECONDS || 8) * 1000);
server.listen(PORT, '127.0.0.1', () => log(`Hatful is on http://localhost:${PORT} (round on ${net}, ${chain.causes.length} causes)${zc.test ? ' TEST MODE: Zcash is invented here' : ''}`));
