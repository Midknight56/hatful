// The page's private door. Three things in Hatful tie a person to a hidden gift by asking:
//   - "is my gift counted?"      (asks BNB Chain about one payment)
//   - "give me my giver's pass"  (sends a proof and an address)
//   - "count it all again"       (asks a Zcash light server for the round's blocks)
// So these questions go out through the Nym mixnet, or not at all. The browser's own rules for
// this page (server/headers.mjs) block every direct way out.
// `npm run build:web` packs this file into web/vendor/private.js.
import { Contract, FetchRequest, JsonRpcProvider, sha256, toUtf8Bytes } from 'ethers';
import { Book, LightServer, loadCounter } from '../../count/zcash.mjs';
import { giftLeaf, merkleProof } from '../../count/gifts.mjs';
import { marksOf, newPass, provePass } from '../../count/passes.mjs';
import { abi } from '../../artifacts/contracts/Hatful.sol/Hatful.json';

export { newPass };

/** Every question that left through the door: where it went, how long it took, how much came back. */
export const asked = [];

let door = null;
/** Opens the mixnet tunnel once. When it cannot open, nothing is asked. */
export function openDoor(round, say = () => {}) {
  door ??= (async () => {
    // The test chain runs on the visitor's own computer. A mixnet cannot reach it, and nobody listens there.
    if (round.chain.local) return { fetch: (...a) => fetch(...a), ms: 0, mixnet: false };
    say('Loading the mixnet program…');
    const mix = await import('@nymproject/mix-fetch');
    say('Opening a tunnel through the Nym mixnet. This takes 5 to 30 seconds…');
    const t0 = performance.now();
    await mix.setupMixTunnel();
    return { fetch: mix.mixFetch, ms: Math.round(performance.now() - t0), mixnet: true };
  })().then((d) => ({ ...d, fetch: noted(d.fetch) }));
  door.catch(() => { door = null; });
  return door;
}

const noted = (send) => async (url, init) => {
  const line = { host: new URL(url).host, at: Date.now(), ms: null, bytes: 0 };
  asked.push(line);
  const t0 = performance.now();
  const res = await send(url, init);
  const body = await res.arrayBuffer();
  Object.assign(line, { ms: Math.round(performance.now() - t0), bytes: body.byteLength });
  return new Response(res.status === 204 ? null : body, { status: res.status, statusText: res.statusText, headers: res.headers });
};

async function chain(round, say) {
  const { fetch: send } = await openDoor(round, say);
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
  say('Asking BNB Chain through the mixnet…');
  return hat.giftCounted(cause.id, '0x' + gift.txid, gift.index, gift.zat, proof);
}

/** The line of text that a cause signs in its Zcash wallet to move its payout. */
export async function payoutText(round, causeId, to, say) {
  return (await chain(round, say)).payoutMessage(causeId, to);
}

/**
 * Counts the whole round again in this browser: every Zcash block since the round began, with the
 * causes' public counting keys. Then it compares each cause with what BNB Chain has accepted.
 * @param onStep hears { from, at, to, notes } after each part
 */
export async function countRound(round, say, onStep = () => {}) {
  const wasm = fetch('vendor/counter.wasm').then((r) => r.arrayBuffer()).then(loadCounter);
  const hat = await chain(round, say);
  const { fetch: send, ms } = await openDoor(round);
  say('Asking BNB Chain what it has accepted…');
  const server = new LightServer({ url: round.zcash.lightServer, fetch: send });
  const [board, tip, counter] = await Promise.all([hat.board(), server.tip(), wasm]);
  const causes = round.causes.map(({ id, key, name }) => ({ id, key, name }));
  for (const c of causes) {
    if (sha256(toUtf8Bytes(c.key)) !== board.causes[c.id - 1].keyHash) throw new Error(`The counting key of "${c.name}" is not the one on BNB Chain.`);
  }
  say('Reading Zcash, block by block…');
  const t0 = performance.now();
  const book = new Book({ counter, server, causes, from: round.zcash.from });
  await book.readTo(tip, onStep);
  return {
    tunnelMs: ms, readMs: Math.round(performance.now() - t0), ...book.read, from: round.zcash.from, to: tip,
    causes: causes.map((c) => {
      const on = board.causes[c.id - 1];
      const then = on.lastHeight === 0n ? null : book.count(c.id, Number(on.lastHeight));
      const now = book.count(c.id);
      return {
        id: c.id, name: c.name, gifts: now.gifts, heldZat: now.heldZat, lastHeight: Number(on.lastHeight),
        acceptedGifts: Number(on.gifts), root: then?.root ?? now.root, acceptedRoot: on.giftsRoot, newer: now.gifts - Number(on.gifts),
        same: then === null ? on.gifts === 0n : then.root === on.giftsRoot && then.passRoot === on.passRoot && then.gifts === Number(on.gifts) && then.heldZat <= on.peakHeld,
      };
    }),
  };
}

/** Makes the proof for a giver's pass, and hands it to the public page through the mixnet. */
export async function askPass(round, { cause, secret, holder, prover }, say) {
  const marks = marksOf(cause.seen.list.filter((g) => g.height <= cause.chain.lastHeight));
  say('Making the proof on your own computer…');
  const p = await provePass({
    prover, files: { wasm: 'pass/semaphore-16.wasm', zkey: 'pass/semaphore-16.zkey' },
    secret, marks, chainId: round.chain.chainId, round: round.hatful, causeId: cause.id, holder,
  });
  return { causeId: p.causeId, holder: p.holder, depth: p.depth, root: String(p.root), mark: String(p.mark), points: p.points, crowd: marks.length };
}
