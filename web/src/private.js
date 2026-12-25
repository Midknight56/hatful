// The page's private door. What a visitor does can tie a person to a hidden gift, just by asking:
//   - "is my gift counted?"               (asks BNB Chain about one payment)
//   - "is this payment really on Zcash?"  (asks an independent light server for its block)
//   - "give me my giver's pass"           (sends a proof and an address)
//   - "drop a gift", "lock a match", "move my payout"  (jobs for the keeper)
// So all of it goes out through the Nym mixnet, or not at all. The browser's own rules for this
// page (server/headers.mjs) block every way out to another address.
// `npm run build:web` packs this file into web/vendor/private.js.
import { Contract, FetchRequest, JsonRpcProvider, sha256, toUtf8Bytes } from 'ethers';
import { Book, LightServer, PageBlocks, confirm, loadCounter } from '../../count/zcash.mjs';
import { openers } from './openers.js';
import { openTunnel } from './tunnel.js';
import { giftLeaf, merkleProof } from '../../count/gifts.mjs';
import { marksOf, newPass, provePass } from '../../count/passes.mjs';
import { abi } from '../../artifacts/contracts/Hatful.sol/Hatful.json';

export { newPass, openTunnel };

/** Every question of the page: where it went, by which way, how long it took, how much came back. */
export const asked = [];

/**
 * Opens the tunnel at the first sign of interest, and a first connection to each server in it. Both
 * take some seconds, so they begin before the visitor presses the button that needs them.
 */
export async function warm(round, ...what) {
  const first = {
    page: [location.origin, async () => (await wayTo(location.origin))(`${location.origin}/api/job/none`)],
    chain: [round.chain.rpc, async () => (await chain(round)).runner.provider.getBlockNumber()],
    zcash: [round.zcash.lightServer, async () => new LightServer({ url: round.zcash.lightServer, fetch: await readerOf(round.zcash.lightServer) }).tip()],
  };
  await Promise.allSettled(what.map((w) => first[w]).filter(([url]) => url && !isHere(url)).map(([, ask]) => ask()));
}

/** True for an address on the visitor's own computer. Nobody can listen on the way there. */
const isHere = (url) => ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
const direct = noted((...a) => fetch(...a), false);
const throughMixnet = noted(async (url, init) => (await openTunnel()).send(url, init), true);

/** The way to one address: through the mixnet, or not at all. Only this computer itself is asked directly. */
export async function wayTo(url, say) {
  if (isHere(url)) return direct;
  await openTunnel(say);
  return throughMixnet;
}

/** A question that only reads is asked again when its answer got lost on the way. A job never is: see `job` in app.js. */
async function readerOf(url, say) {
  const send = await wayTo(url, say);
  return async (...question) => {
    for (let left = 2; ; left--) {
      try { return await send(...question); } catch (e) { if (!left) throw e; }
    }
  };
}

function noted(send, mixnet) {
  return async (url, init) => {
    const line = { host: new URL(url).host, mixnet, at: Date.now(), ms: null, bytes: 0 };
    asked.push(line);
    const t0 = performance.now();
    const res = await send(url, init);
    const body = await res.arrayBuffer();
    Object.assign(line, { ms: Math.round(performance.now() - t0), bytes: body.byteLength });
    return new Response(res.status === 204 ? null : body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

async function chain(round, say) {
  const send = await readerOf(round.chain.rpc, say);
  const request = new FetchRequest(round.chain.rpc);
  request.getUrlFunc = async (req) => {
    const res = await send(req.url, { method: req.method, headers: req.headers, body: req.body ?? undefined });
    return { statusCode: res.status, statusMessage: res.statusText, headers: Object.fromEntries(res.headers), body: new Uint8Array(await res.arrayBuffer()) };
  };
  const provider = new JsonRpcProvider(request, round.chain.chainId, { staticNetwork: true, batchMaxCount: 1 });
  return new Contract(round.hatful, abi, provider);
}

/** Asks BNB Chain itself if a gift is inside the last accepted count of its cause. */
export async function isCounted(round, cause, gift, say) {
  const inCount = cause.seen.list.filter((g) => g.height <= cause.chain.lastHeight);
  const leaf = giftLeaf(gift);
  const proof = merkleProof(inCount.map(giftLeaf), leaf);
  if (!proof) return false; // the gift is newer than the last accepted count
  const hat = await chain(round, say);
  say('Asking BNB Chain…');
  return hat.giftCounted(cause.id, '0x' + gift.txid, gift.index, gift.zat, proof);
}

/** The line of text that a cause signs in its Zcash wallet to move its payout. */
export async function payoutText(round, causeId, to, say) {
  return (await chain(round, say)).payoutMessage(causeId, to);
}

/**
 * Counts the whole round again in this browser, and trusts nobody:
 *   1. It reads every Zcash block since the round began, and opens the gifts with the public keys.
 *   2. It asks BNB Chain, through the mixnet, what it has accepted, and compares.
 *   3. It asks an independent Zcash server, through the mixnet, for each payment that it found.
 *      So a list of invented gifts on our own address would be found out.
 * @param on { say, step } step hears { from, at, to, notes } after each part of the blocks
 */
export async function countRound(round, { say = () => {}, step = () => {} } = {}) {
  const causes = round.causes.map(({ id, key, name }) => ({ id, key, name }));
  warm(round, 'chain', 'zcash');
  say('Reading every Zcash block of this round…');
  const wasm = await fetch(new URL('./counter.wasm', import.meta.url)).then((r) => r.arrayBuffer());
  const t0 = performance.now();
  const opener = await openers(wasm, causes.map((c) => c.key));
  const book = new Book({ counter: await loadCounter(wasm), server: new PageBlocks(), causes, from: round.zcash.from, step: 250, opener });
  try { await book.readTo(round.zcash.tip, step); } finally { opener.close(); }
  const readMs = Math.round(performance.now() - t0);
  const gifts = book.notes.filter((n) => n.gift);
  step({ from: round.zcash.from, at: round.zcash.tip, to: round.zcash.tip, notes: book.notes, done: true });

  const hat = await chain(round, say);
  say('Asking BNB Chain through the mixnet what it has accepted…');
  const board = await hat.board();
  if (Number(board.openHeight) !== round.zcash.from) throw new Error(`BNB Chain says that this round begins at block ${board.openHeight}, and the page says ${round.zcash.from}.`);
  const same = causes.map((c) => {
    const on = board.causes[c.id - 1];
    if (sha256(toUtf8Bytes(c.key)) !== on.keyHash) throw new Error(`The counting key of "${c.name}" is not the one on BNB Chain.`);
    const then = book.count(c.id, Math.min(Number(on.lastHeight), book.next - 1));
    const now = book.count(c.id);
    return {
      name: c.name, gifts: now.gifts, heldZat: now.heldZat, newer: now.gifts - then.gifts, acceptedGifts: Number(on.gifts), root: then.root,
      same: then.root === on.giftsRoot && then.passRoot === on.passRoot && then.gifts === Number(on.gifts) && then.heldZat <= on.peakHeld,
    };
  });

  say('Asking an independent Zcash server for each payment…');
  const server = new LightServer({ url: round.zcash.lightServer, fetch: await readerOf(round.zcash.lightServer, say) });
  const missing = await confirm({ counter: await loadCounter(wasm), server, causes, gifts, atOnce: 40, say: (n) => say(`Asking an independent Zcash server for each payment… ${n}`) });
  return { ...book.read, readMs, from: round.zcash.from, to: book.next - 1, gifts: gifts.length, causes: same, missing };
}

/**
 * Makes the proof for a giver's pass on the giver's own computer. The secret never leaves it.
 * @returns what the job "pass" wants, and `crowd`: how many givers the proof hides among
 */
export async function makePass(round, { cause, secret, holder, prover }) {
  const marks = marksOf(cause.seen.list.filter((g) => g.height <= cause.chain.lastHeight));
  const p = await provePass({
    prover, files: { wasm: new URL('../pass/semaphore-16.wasm', import.meta.url).href, zkey: new URL('../pass/semaphore-16.zkey', import.meta.url).href },
    secret, marks, chainId: round.chain.chainId, round: round.hatful, causeId: cause.id, holder,
  });
  return { crowd: marks.length, job: { ...p, root: String(p.root), mark: String(p.mark) } };
}

/** True when the gift with this secret is inside the last accepted count. */
export function passIsReady(cause, secret) {
  const { note } = newPass(secret);
  return cause.seen.list.some((g) => g.note === note && g.height <= cause.chain.lastHeight);
}
