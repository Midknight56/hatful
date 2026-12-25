// Reads Zcash from a public light server and counts the gifts of each cause.
//
// The same file runs in the browser page, in the keeper and in the command line count. It needs
//   - the counter (web/vendor/counter.wasm, built from the folder counter/),
//   - the causes' public counting keys,
//   - a light server that speaks gRPC over the web, and a `fetch` to reach it. The page and the
//     keeper pass the fetch of the Nym mixnet, so the light server never sees who asks.
//
// Nothing here can spend. Nothing here needs an account, a wallet or a password.
import { countNotes } from './gifts.mjs';

/** Public light servers that answer a browser page. */
export const LIGHT_SERVERS = {
  test: 'https://zcash-testnet.chainsafe.dev',
  main: 'https://zcash-mainnet.chainsafe.dev',
};
const SERVICE = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/';

// ---- the few messages that go to a light server, in protobuf ----
const number = (n) => {
  const out = [];
  let v = BigInt(n);
  do { const b = Number(v & 0x7fn); v >>= 7n; out.push(v ? b | 0x80 : b); } while (v);
  return out;
};
const field = (id, bytes) => [...number((id << 3) | 2), ...number(bytes.length), ...bytes];
const blockId = (height) => [0x08, ...number(height)];
const frame = (message) => {
  const out = new Uint8Array(5 + message.length);
  new DataView(out.buffer).setUint32(1, message.length);
  out.set(message, 5);
  return out;
};

/** The parts of one protobuf message: [field number, number or bytes]. */
function* parts(bytes) {
  let at = 0;
  const num = () => { let v = 0n, s = 0n, b; do { b = bytes[at++]; v |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return Number(v); };
  while (at < bytes.length) {
    const tag = num();
    if ((tag & 7) === 0) yield [tag >> 3, num()];
    else if ((tag & 7) === 2) { const n = num(); yield [tag >> 3, bytes.subarray(at, at += n)]; }
    else throw new Error('the light server sent a message of an unknown kind');
  }
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

/** One public light server. It sees which blocks are asked for, and nothing about the keys. */
export class LightServer {
  constructor({ url, fetch: get = globalThis.fetch.bind(globalThis), timeoutMs = 60000 }) {
    Object.assign(this, { url: url.replace(/\/$/, ''), get, timeoutMs });
  }

  async ask(method, message) {
    const res = await this.get(this.url + SERVICE + method, {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1', accept: 'application/grpc-web+proto' },
      body: frame(message),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`the light server answered ${res.status}`);
    // When a request is refused at once, the reason stands in the headers and the body is empty.
    const refused = res.headers.get('grpc-status');
    if (refused && refused !== '0') throw new Error(`the light server refused: ${res.headers.get('grpc-message') || 'no reason given'} (code ${refused})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** The first message of an answer. */
  static first(body) {
    if (body.length < 5 || body[0] & 0x80) {
      const why = /grpc-message:\s*(.*)/i.exec(new TextDecoder().decode(body.subarray(5)))?.[1];
      throw new Error('the light server sent no answer' + (why ? ': ' + why.trim() : ''));
    }
    return body.subarray(5, 5 + new DataView(body.buffer, body.byteOffset).getUint32(1));
  }

  /** Height of the newest block. */
  async tip() {
    for (const [id, value] of parts(LightServer.first(await this.ask('GetLatestBlock', [])))) if (id === 1) return value;
    throw new Error('the light server did not say how high the chain is');
  }

  /** Whole compact blocks from one height to another, both included, as the counter reads them. */
  blocks(from, to) {
    return this.ask('GetBlockRange', [...field(1, blockId(from)), ...field(2, blockId(to))]);
  }

  /** One whole transaction, as it stands on the chain. */
  async transaction(txid) {
    const id = [...fromHex(txid)].reverse();
    for (const [f, value] of parts(LightServer.first(await this.ask('GetTransaction', field(3, id))))) if (f === 1) return value;
    throw new Error('the light server does not know this payment');
  }
}

/** The counter that was built from the folder counter/. `wasm` holds the bytes of counter.wasm. */
export async function loadCounter(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const c = instance.exports;
  const answer = (code) => {
    const text = new Uint8Array(c.memory.buffer, c.said(), c.said_len()).slice();
    if (code !== 0) throw new Error(new TextDecoder().decode(text));
    return text;
  };
  const withBytes = (bytes, use) => {
    const at = c.room(bytes.length);
    new Uint8Array(c.memory.buffer, at, bytes.length).set(bytes);
    try { return answer(use(at, bytes.length)); } finally { c.give_back(at, bytes.length); }
  };
  const json = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
  return {
    start: (linked) => c.start(linked ? 1 : 0),
    addKey: (key) => Number(new TextDecoder().decode(withBytes(new TextEncoder().encode(key), (at, n) => c.add_key(at, n)))),
    watch: (key, mark) => void withBytes(fromHex(mark), (at, n) => c.watch(key, at, n)),
    scan: (body) => json(withBytes(body, (at, n) => c.scan(at, n))),
    sealedNote: (note, tx) => {
      const action = fromHex(note.action);
      const both = new Uint8Array(action.length + tx.length);
      both.set(action);
      both.set(tx, action.length);
      return withBytes(both, (at, n) => c.sealed_note(note.key, note.pool === 'ironwood' ? 1 : 0, at, n));
    },
  };
}

/** The words of a sealed note. A note that holds no words gives an empty text. */
export function noteWords(memo) {
  if (!memo.length || memo[0] > 0xf4) return '';
  let end = memo.length;
  while (end > 0 && memo[end - 1] === 0) end--;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(memo.subarray(0, end)); } catch { return ''; }
}

/**
 * Counts the gifts of a few causes, block by block, without a gap.
 *   const book = new Book({ counter, server, causes, from });
 *   await book.readTo(height);
 *   book.count(causeId, height)  ->  { height, heldZat, gifts, root, list, leaves }
 */
export class Book {
  /**
   * @param causes [{ id, key }] with each cause's public counting key
   * @param from   the first block to read. No gift is older than the round itself.
   * @param saved  what `save()` gave earlier, to go on from there
   */
  constructor({ counter, server, causes, from, step = 1000, saved = null }) {
    Object.assign(this, { counter, server, causes, step });
    this.next = saved?.next ?? from;
    this.notes = saved?.notes ?? [];
    this.read = { blocks: 0, actions: 0, bytes: 0 };
    counter.start(true);
    this.ids = causes.map((c) => { counter.addKey(c.key); return c.id; });
    for (const n of this.notes) if (!n.spentAt) counter.watch(this.ids.indexOf(n.cause), n.mark);
  }

  save() { return { next: this.next, notes: this.notes }; }

  /** Reads every block up to `height`. `say` hears how far it is, after each step. */
  async readTo(height, say = () => {}) {
    const start = this.next;
    while (this.next <= height) {
      const to = Math.min(height, this.next + this.step - 1);
      const body = await this.server.blocks(this.next, to);
      this.take(body, to);
      say({ from: start, at: to, to: height });
    }
  }

  /** Takes in one answer of the light server. It must end at block `to`. */
  take(body, to) {
    const got = this.counter.scan(body);
    if (got.first !== this.next || got.height !== to) throw new Error(`the light server sent blocks ${got.first} to ${got.height}, not ${this.next} to ${to}`);
    for (const p of got.spent) Object.assign(this.notes.find((n) => n.mark === p.mark) ?? {}, { spentAt: p.height, spentIn: p.txid });
    // A note can be found and spent inside one answer, so the new notes are added with that in mind.
    for (const f of got.found) {
      const gone = got.spent.find((p) => p.mark === f.mark);
      this.notes.push({ ...f, cause: this.ids[f.key], ...(gone ? { spentAt: gone.height, spentIn: gone.txid } : {}) });
    }
    this.read.blocks += got.blocks;
    this.read.actions += got.actions;
    this.read.bytes += body.length;
    this.next = to + 1;
    return got;
  }

  /** The count of one cause at one block. */
  count(cause, height = this.next - 1) {
    if (height >= this.next) throw new Error('that block is not read yet');
    return countNotes(this.notes.filter((n) => n.cause === cause), height);
  }
}
