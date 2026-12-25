// Where the keeper learns about Zcash.
//   realZcash  our own counter. It reads a public light server with the public counting keys.
//   fakeZcash  an invented chain in memory. FOR AUTOMATED TESTS ONLY. The page shows a red banner.
// Both answer the same questions:
//   refresh()              read what is new, and give the newest block that is counted
//   count(cause, height)   the count of one cause at one block
//   waiting(cause)         gifts that are sent and not in a block yet
//   blocks(from, to)       the raw blocks for a visitor who counts again in the browser
//   payment(txid)          one raw payment, for the same visitor
//   house                  the wallet that gives practice gifts for visitors, or null
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { countAt } from '../count/gifts.mjs';
import { Book, LIGHT_SERVERS, LightServer, loadCounter } from '../count/zcash.mjs';
import { Zecd, readSecret } from '../count/zecd.mjs';
import { root } from './config.mjs';
import { need } from './env.mjs';
import { Shelf } from './shelf.mjs';

/** The house wallet: a wallet server with practice coins (see docs/RUN.md). */
export function houseWallet() {
  if (!process.env.ZCASH_HOUSE_RPC) return null;
  return new Zecd({ url: process.env.ZCASH_HOUSE_RPC, password: readSecret(need('ZCASH_HOUSE_PASSWORD')) });
}

/**
 * @param from      the first Zcash block of the round
 * @param causes    [{ id, key }]
 * @param fetch     the fetch to use. The keeper passes the one of the Nym mixnet.
 * @param dataDir   where the blocks and the counted notes are kept, so a restart does not read them again
 * @param depth     how deep a block must be before its gifts are counted (1 = the newest block)
 */
export async function realZcash({ network, from, causes, fetch, dataDir, depth = 1 }) {
  const counter = await loadCounter(fs.readFileSync(root('counter/counter.wasm')));
  const url = process.env.ZCASH_LIGHT_SERVER || LIGHT_SERVERS[network];
  const server = new LightServer({ url, fetch });
  fs.mkdirSync(dataDir, { recursive: true });
  const shelf = new Shelf(path.join(dataDir, `blocks-from-${from}.bin`), from);
  const stateFile = path.join(dataDir, 'notes.json');
  const who = causes.map((c) => c.id + ' ' + c.key).join('\n');
  let saved = null;
  if (fs.existsSync(stateFile)) {
    const kept = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (kept.who === who && kept.from === from) saved = kept;
  }
  // Blocks that are on the shelf are not asked for again.
  const stored = {
    transaction: (txid) => server.transaction(txid),
    blocks: async (from, to) => shelf.take(from, to) ?? shelf.put(from, await server.blocks(from, to)),
  };
  const book = new Book({ counter, server: stored, causes, from, saved });
  const back = book.goBack.bind(book);
  book.goBack = (n) => { back(n); shelf.cut(book.next); }; // the chain changed: the newest blocks are read again
  const payments = new Map();
  const sent = [];
  return {
    test: false,
    lightServer: url,
    from,
    async refresh() {
      const tip = (await server.tip()) - (depth - 1);
      if (tip >= book.next) {
        await book.readTo(tip);
        fs.writeFileSync(stateFile, JSON.stringify({ who, from, ...book.save() }));
      }
      return book.next - 1;
    },
    count: (cause, height) => book.count(cause, height),
    blocks: (from, to) => shelf.take(from, Math.min(to, book.next - 1)),
    async payment(txid) {
      if (!book.notes.some((n) => n.txid === txid)) return null; // only the payments of this round
      if (!payments.has(txid)) payments.set(txid, await server.transaction(txid));
      return payments.get(txid);
    },
    waiting(cause) {
      const old = Date.now() - 3600 * 1000;
      return sent.filter((g) => g.cause === cause && g.at > old && !book.notes.some((n) => n.txid === g.txid));
    },
    remember: (cause, txid, amount) => sent.push({ cause, txid, amount, at: Date.now() }),
    house: houseWallet(),
  };
}

export function fakeZcash({ causes, from, blockSeconds = Number(process.env.HATFUL_TEST_BLOCK_SECONDS || 3) }) {
  let tip = from;
  let balance = 1;
  const payments = new Map(causes.map((c) => [c.id, []]));
  const causeOf = Object.fromEntries(causes.map((c) => [c.address, c.id]));
  const timer = setInterval(() => {
    tip += 1;
    for (const list of payments.values()) {
      for (const e of list) if (!(e.blockheight > 0)) Object.assign(e, { blockheight: tip, blocktime: Math.floor(Date.now() / 1000) });
    }
  }, blockSeconds * 1000);
  timer.unref();
  return {
    test: true,
    lightServer: null,
    from,
    refresh: async () => tip,
    count: (cause, height) => countAt(payments.get(cause), height),
    waiting: (cause) => payments.get(cause).filter((e) => !(e.blockheight > 0)).map((e) => ({ txid: e.txid, amount: e.amount })),
    remember() {},
    blocks: () => null,
    payment: async () => null,
    house: {
      money: async () => ({ ready: balance, all: balance }),
      sendHidden: async (to, amount, words) => {
        const txid = randomBytes(32).toString('hex');
        payments.get(causeOf[to]).push({ category: 'receive', txid, vout: 0, amount: Number(amount), memoStr: words });
        balance = Math.round((balance - Number(amount) - 0.0001) * 1e8) / 1e8;
        return txid;
      },
    },
  };
}
