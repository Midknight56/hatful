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
import { fromHex } from './light-server.mjs';

export { LIGHT_SERVERS, LightServer } from './light-server.mjs';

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
    /** The one part of a wallet's full viewing key that a cause publishes. It shows only what is counted. */
    countingKey: (full) => new TextDecoder().decode(withBytes(new TextEncoder().encode(full), (at, n) => c.narrow_key(at, n))),
    watch: (key, mark) => void withBytes(fromHex(mark), (at, n) => c.watch(key, at, n)),
    known: (found) => void withBytes(new TextEncoder().encode(found.map((f) => `${f.txid} ${f.pool} ${f.index} ${f.key}`).join('\n')), (at, n) => c.known(at, n)),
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
   * @param opener { atOnce, open(body), sealedNote(key, note, tx) } finds the notes of several parts
   *               at the same time, in other threads. This counter then opens only those, checks the
   *               order of the blocks and follows the spent notes, which takes almost no time.
   */
  constructor({ counter, server, causes, from, step = 1000, saved = null, opener = null }) {
    Object.assign(this, { counter, server, causes, from, step, opener });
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
    let ahead = this.next; // the first block that nobody has asked for yet
    const parts = []; // parts on their way, in order
    while (this.next <= height) {
      while (parts.length < (this.opener?.atOnce ?? 1) && ahead <= height) {
        const to = Math.min(height, ahead + this.step - 1);
        const part = this.server.blocks(ahead, to).then(async (body) => ({ body, to, opened: await this.opener?.open(body) }));
        part.catch(() => {}); // it is looked at when its turn comes
        parts.push(part);
        ahead = to + 1;
      }
      const { body, to, opened } = await parts.shift();
      try {
        this.take(body, opened);
      } catch (e) {
        if (!/the chain changed/.test(e.message) || ++backs > 3) {
          // The counter may have taken in a part of the answer. It must not stay ahead of this book.
          if (!e.nothingRead) this.goBack(BACK);
          throw e;
        }
        this.goBack(BACK);
        parts.length = 0;
        ahead = this.next;
        continue;
      }
      if (this.next <= to) { parts.length = 0; ahead = this.next; } // it sent less than we asked for
      await this.openNotes();
      say({ from: start, at: this.next - 1, to: height, notes: this.notes });
    }
  }

  /** Takes in the next blocks. They must begin right after the last one that is read. */
  take(body, opened = null) {
    if (opened) this.counter.known(opened.found);
    const got = this.counter.scan(body);
    if (!got.blocks || got.first !== this.next) throw Object.assign(new Error(`the light server did not send block ${this.next}`), { nothingRead: !got.blocks });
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
      for (let n = todo.shift(); n; n = todo.shift()) {
        const [key, tx] = [this.ids.indexOf(n.cause), await this.server.transaction(n.txid)];
        n.words = noteWords(this.opener ? await this.opener.sealedNote(key, n, tx) : this.counter.sealedNote(key, n, tx));
      }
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
