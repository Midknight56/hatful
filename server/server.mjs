// The Hatful program: it runs the keeper, serves the page on this computer, and, when a public
// page is set, keeps that page fed and does its jobs.
// Usage: node server/server.mjs [local|bscTestnet]
//   HATFUL_MIXNET=1       every call to BNB Chain, Zcash and the public page goes through the Nym mixnet
//   HATFUL_PUBLIC=<url>   the address of the public page (see relay/). HATFUL_PUBLIC_KEY opens its keeper door.
//   HATFUL_TEST_ZCASH=1   an invented Zcash network, for automated tests only
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { loadEnv } from './env.mjs';
import { loadRound, networkOf, roles, root, providerOf } from './config.mjs';
import { Round } from './round.mjs';
import { fakeZcash, realZcash } from './zcash-source.mjs';
import { headersFor } from './headers.mjs';
import { AGAIN, onlyOneIn, runAsChild } from './again.mjs';

loadEnv();
const net = process.argv[2] || 'local';
const PORT = Number(process.env.PORT || 4880);
const cfg = networkOf(net);
const { chain, zcash: zcashFile, abis } = loadRound(net);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// The mixnet must start before the first call. If one call ever goes around it, the keeper stops.
let mixnet = null;
function newTunnel(why) {
  log(`${why} Starting again with a new one.`);
  mixnet?.flows.save();
  process.exit(AGAIN);
}
if (process.env.HATFUL_MIXNET === '1') {
  if (/127\.0\.0\.1|localhost/.test(cfg.rpc)) throw new Error('the mixnet cannot reach a chain on this computer');
  await runAsChild(fileURLToPath(import.meta.url), process.argv.slice(2), { log });
  const { Flows, startMixnet } = await import('./mixnet.mjs');
  mixnet = await startMixnet({ flows: new Flows(root(`data/${net}/flows.json`), chain.hatful), onDead: () => newTunnel('The tunnel went silent.') });
  log(`all calls go through the Nym mixnet (tunnel ready after ${mixnet.setupMs} ms)`);
  // The way out that the library picked can be silent from the start. One small question finds that out at once.
  await mixnet.mixFetch(cfg.rpc, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  }).catch((e) => newTunnel(`The new tunnel gave no answer (${e.message}).`));
  setInterval(() => {
    mixnet.flows.sawAround(mixnet.bypasses().map((c) => c.host));
    mixnet.flows.save();
  }, 30000);
}
const fetchOut = mixnet?.mixFetch ?? globalThis.fetch;
await onlyOneIn(root(`data/${net}`));
const provider = providerOf(cfg);
const causes = chain.causes.map((c) => ({ id: c.id, ...zcashFile.causes.find((z) => z.wallet === c.wallet) }));
const zcash = process.env.HATFUL_TEST_ZCASH === '1' ? fakeZcash({ causes, from: chain.openHeight })
  : await realZcash({ network: zcashFile.network, from: chain.openHeight, causes, fetch: fetchOut, dataDir: root(`data/${net}`), depth: Number(process.env.HATFUL_DEPTH || 1) });
const round = new Round({ chain, zcashFile, cfg, abis, provider, who: roles(net, provider), zcash, mixnet, dataFile: root(`data/${net}/events.json`), log });

// ---- the page on this computer ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const webRoot = root('web');
// On a test chain the page also asks this computer itself: the chain, and the test's own light server.
const headers = headersFor({ alsoAsk: [cfg.rpc, zcash.lightServer].filter((url) => cfg.testKeys && url?.startsWith('http://127.0.0.1:')) });

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** The blocks and payments for a visitor who counts again. undefined: another question. null: not here. */
async function rawZcash(pathname) {
  const range = /^\/zcash\/blocks\/(\d{1,9})\/(\d{1,9})$/.exec(pathname);
  if (range) return zcash.blocks(Number(range[1]), Number(range[2]));
  const one = /^\/zcash\/payment\/([0-9a-f]{64})$/.exec(pathname);
  if (one) return zcash.payment(one[1]);
  return undefined;
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4000) throw Object.assign(new Error('too much data'), { status: 413 });
  }
  return text ? JSON.parse(text) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/round' && req.method === 'GET') return sendJson(res, 200, round.view());
    if (url.pathname.startsWith('/api/') && req.method === 'POST') return sendJson(res, 200, await round.run(url.pathname.slice(5), await readBody(req)));
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'no such question' });
    const raw = await rawZcash(url.pathname);
    if (raw !== undefined) {
      res.writeHead(raw ? 200 : 404, { ...headers, 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(raw ?? undefined);
    }
    const file = path.join(webRoot, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { ...headers, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.shortMessage || e.message });
  }
});

await round.pass();
setInterval(() => round.pass(), Number(process.env.PASS_SECONDS || (mixnet ? 15 : 8)) * 1000);
// The last net under a tunnel that fails in a way we do not know: ten minutes without one good pass.
if (mixnet) {
  setInterval(() => {
    if (Date.now() - round.goodAt > 600000) newTunnel('No good pass for ten minutes.');
  }, 30000);
}
const publicPage = process.env.HATFUL_PUBLIC;
if (publicPage && cfg.testKeys && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(publicPage)) {
  log('a test round stays on this computer: the public page gets nothing from it');
} else if (publicPage) {
  const { PublicPage } = await import('./relay.mjs');
  new PublicPage({ url: publicPage, key: process.env.HATFUL_PUBLIC_KEY, fetch: fetchOut, round, log }).start();
}
server.listen(PORT, '127.0.0.1', () => log(`Hatful is on http://localhost:${PORT} (round on ${net}, ${chain.causes.length} causes)${zcash.test ? ' TEST MODE: Zcash is invented here' : ''}`));
