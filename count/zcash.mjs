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

/**
 * The same blocks and payments, from the address of the page itself. Every visitor loads the same
 * list, so asking for it says nothing about a gift. What it holds is checked in `confirm`.
 */
export class PageBlocks {
  constructor({ base = '', fetch: get = globalThis.fetch.bind(globalThis) } = {}) { Object.assign(this, { base, get }); }
  async ask(path) {
    const res = await this.get(this.base + path);
    if (!res.ok) throw new Error(`the page has no answer for ${path} (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  blocks(from, to) { return this.ask(`/zcash/blocks/${from}/${to}`); }
  transaction(txid) { return this.ask(`/zcash/payment/${txid}`); }
}

/**
 * Asks an independent light server for each block that holds one of these gifts, and opens the
 * gifts again from its answer. Gives the gifts that it could not find there.
 */
export async function confirm({ counter, server, causes, gifts, atOnce = 8, say = () => {} }) {
  counter.start(false);
  const ids = causes.map((c) => { counter.addKey(c.key); return c.id; });
  const heights = [...new Set(gifts.map((g) => g.height))];
  const seen = new Set();
  let done = 0;
  const name = (cause, g) => [cause, g.txid, g.index, g.zat, g.height].join(' ');
  const one = async () => {
    for (let h = heights.shift(); h !== undefined; h = heights.shift()) {
      for (const f of counter.scan(await server.blocks(h, h)).found) seen.add(name(ids[f.key], f));
      say(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, heights.length) }, one));
  return gifts.filter((g) => !seen.has(name(g.cause, g)));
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
    sealedNote: (key, note, tx) => {
      const action = fromHex(note.action);
      const both = new Uint8Array(action.length + tx.length);
      both.set(action);
      both.set(tx, action.length);
      return withBytes(both, (at, n) => c.sealed_note(key, note.pool === 'ironwood' ? 1 : 0, at, n));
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

/** Blocks to read again after a restart, or when the chain replaced its newest blocks. */
const BACK = 100;

/**
 * Counts the gifts of a few causes, block by block, without a gap.
 *   const book = new Book({ counter, server, causes, from });
 *   await book.readTo(height);
 *   book.count(causeId, height)  ->  { height, heldZat, gifts, root, passRoot, list, leaves, marks }
 */
export class Book {
  /**
   * @param causes [{ id, key }] with each cause's public counting key
   * @param from   the first block to read. No gift is older than the round itself.
   * @param saved  what `save()` gave earlier, to go on from there
   */
  constructor({ counter, server, causes, from, step = 1000, saved = null }) {
    Object.assign(this, { counter, server, causes, from, step });
    this.next = saved?.next ?? from;
    this.notes = structuredClone(saved?.notes ?? []);
    this.read = { blocks: 0, actions: 0, bytes: 0 };
    this.goBack(saved ? BACK : 0);
  }

  save() { return { next: this.next, notes: this.notes }; }

  /** Forgets the newest blocks, and starts the counter with what is left. */
  goBack(blocks) {
    this.next = Math.max(this.from, this.next - blocks);
    this.notes = this.notes.filter((n) => n.height < this.next);
    for (const n of this.notes) if (n.spentAt >= this.next) { delete n.spentAt; delete n.spentIn; }
    this.counter.start(true);
    this.ids = this.causes.map((c) => { this.counter.addKey(c.key); return c.id; });
    for (const n of this.notes) if (!n.spentAt) this.counter.watch(this.ids.indexOf(n.cause), n.mark);
  }

  /** Reads every block up to `height`. `say` hears how far it is, after each step. */
  async readTo(height, say = () => {}) {
    const start = this.next;
    let backs = 0;
    while (this.next <= height) {
      const body = await this.server.blocks(this.next, Math.min(height, this.next + this.step - 1));
      try {
        this.take(body);
      } catch (e) {
        if (!/the chain changed/.test(e.message) || ++backs > 3) throw e;
        this.goBack(BACK);
        continue;
      }
      await this.openNotes();
      say({ from: start, at: this.next - 1, to: height, notes: this.notes });
    }
  }

  /** Takes in the next blocks. They must begin right after the last one that is read. */
  take(body) {
    const got = this.counter.scan(body);
    if (!got.blocks || got.first !== this.next) throw new Error(`the light server did not send block ${this.next}`);
    // A note can be found and spent inside one answer, so the new notes are added first.
    for (const { key, ...f } of got.found) this.notes.push({ ...f, cause: this.ids[key] });
    for (const p of got.spent) Object.assign(this.notes.find((n) => n.mark === p.mark), { spentAt: p.height, spentIn: p.txid });
    this.read.blocks += got.blocks;
    this.read.actions += got.actions;
    this.read.bytes += body.length;
    this.next = got.height + 1;
    return got;
  }

  /**
   * Opens the sealed note of each new gift. The blocks hold only the first bytes of a note, so
   * each payment is asked for once.
   */
  async openNotes(atOnce = 6) {
    const todo = this.notes.filter((n) => n.gift && n.words === undefined);
    const one = async () => {
      for (let n = todo.shift(); n; n = todo.shift()) n.words = noteWords(this.counter.sealedNote(this.ids.indexOf(n.cause), n, await this.server.transaction(n.txid)));
    };
    await Promise.all(Array.from({ length: Math.min(atOnce, todo.length) }, one));
  }

  /** The count of one cause at one block. */
  count(cause, height = this.next - 1) {
    if (height >= this.next) throw new Error('that block is not read yet');
    const notes = this.notes.filter((n) => n.cause === cause && n.height <= height);
    if (notes.some((n) => n.gift && n.words === undefined)) throw new Error('the sealed note of a gift is not read yet');
    return countNotes(notes, height);
  }
}
