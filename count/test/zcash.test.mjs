// The counter on real blocks of the Zcash practice network. The file next to this test holds the
// answers that a public light server gave on 25 Dec 2026, so the test needs no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Book, LightServer, confirm, loadCounter, noteWords } from '../zcash.mjs';
import { countAt, sameTally } from '../gifts.mjs';
import { Shelf } from '../../server/shelf.mjs';

const here = (p) => new URL(p, import.meta.url);
const real = JSON.parse(fs.readFileSync(here('real-blocks.json'), 'utf8'));
const blocks = Buffer.from(real.blocks, 'base64');
const payments = Object.fromEntries(Object.entries(real.payments).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
const spend = JSON.parse(fs.readFileSync(here('spend-blocks.json'), 'utf8')); // made by counter/tests/spend.rs
const wasm = fs.readFileSync(here('../../counter/counter.wasm'));

// A stand in for the light server, with the real answers.
const frames = [];
for (let at = 0; at < blocks.length;) { const end = at + 5 + blocks.readUInt32BE(at + 1); frames.push(blocks.subarray(at, end)); at = end; }
const server = (change = (b) => b) => ({
  asked: [],
  async blocks(from, to) { this.asked.push([from, to]); return new Uint8Array(change(Buffer.concat(frames.slice(from - real.from, to - real.from + 1)), from, to)); },
  async transaction(txid) { return new Uint8Array(payments[txid]); },
});
const book = async (over = {}) => new Book({ counter: await loadCounter(wasm), server: server(), causes: real.causes, from: real.from, step: 20, ...over });

test('finds the two real gifts, opens their notes, and gives the count that BNB Chain accepted', async () => {
  const b = await book();
  await b.readTo(real.to);
  for (const want of real.accepted) {
    const got = b.count(want.cause);
    assert.equal(got.root, want.giftsRoot);
    assert.equal(got.gifts, want.gifts);
    assert.equal(String(got.heldZat), want.heldZat);
  }
  assert.deepEqual(b.notes.map((n) => n.words), ['hatful practice gift', 'hatful gift']);
  assert.deepEqual(b.notes.map((n) => n.pool), ['ironwood', 'ironwood']);
});

test('a count at an earlier block leaves the later gift out, and an unread block has no count', async () => {
  const b = await book();
  await b.readTo(real.to);
  const [first] = b.notes;
  assert.equal(b.count(first.cause, first.height).gifts, 1);
  assert.equal(b.count(first.cause, first.height - 1).gifts, 0);
  assert.throws(() => b.count(first.cause, real.to + 1), /not read yet/);
});

test('it goes on after a stop with the same result', async () => {
  const one = await book();
  await one.readTo(real.from + 60);
  const two = await book({ saved: JSON.parse(JSON.stringify(one.save())) });
  await two.readTo(real.to);
  const whole = await book();
  await whole.readTo(real.to);
  for (const { cause } of real.accepted) assert.ok(sameTally(one.next > real.to ? one.count(cause) : two.count(cause), whole.count(cause)));
});

test('a missing block stops the count', async () => {
  const hole = server((b, from, to) => (from <= real.from + 30 && to >= real.from + 30 ? Buffer.concat(frames.filter((_, i) => i !== 30 && i + real.from >= from && i + real.from <= to)) : b));
  await assert.rejects((await book({ server: hole })).readTo(real.to), /some blocks are missing/);
});

test('when the chain replaces its newest blocks, it goes back and reads them again', async () => {
  // First answer: a block with another hash at the end. Then the true blocks.
  let lied = false;
  const at = 45;
  const changed = Buffer.from(frames[at]);
  const hash = changed.indexOf(Buffer.from([0x1a, 0x20])); // field 3 of a block: its hash, 32 bytes
  changed[hash + 5] ^= 0xff;
  const s = server((b, from, to) => {
    if (lied || to !== real.from + at) return b;
    lied = true;
    return Buffer.concat([...frames.slice(from - real.from, at), changed]);
  });
  const b = await book({ server: s });
  await b.readTo(real.from + at);
  assert.ok(lied);
  await b.readTo(real.to);
  assert.equal(s.asked.filter(([from]) => from === real.from).length, 2, 'it read the first blocks a second time');
  for (const want of real.accepted) assert.equal(b.count(want.cause).root, want.giftsRoot);
});

test('a gift that only our own list holds is found out by the independent server', async () => {
  const b = await book();
  await b.readTo(real.to);
  const gifts = b.notes.filter((n) => n.gift);
  const ask = (s) => async (g) => confirm({ counter: await loadCounter(wasm), server: s, causes: real.causes, gifts: g });
  assert.deepEqual(await ask(server())(gifts), []);
  const invented = { ...gifts[0], zat: gifts[0].zat * 100 };
  assert.deepEqual(await ask(server())([gifts[1], invented]), [invented]);
});

/** Helpers as the page has them, but without threads: each part is read alone, by its own counter. */
const helpers = async (causes) => {
  const c = await loadCounter(wasm);
  const fresh = () => { c.start(true); for (const { key } of causes) c.addKey(key); return c; };
  return { atOnce: 3, open: async (body) => fresh().scan(body), sealedNote: async (...a) => fresh().sealedNote(...a) };
};

test('helpers that look for the gifts first give the same books', async () => {
  const [alone, helped] = [await book(), await book({ opener: await helpers(real.causes) })];
  await alone.readTo(real.to);
  await helped.readTo(real.to);
  assert.equal(helped.notes.length, 2);
  assert.deepEqual(helped.save(), alone.save());
});

test('a cause that spends a gift holds less and keeps its gift count, in every way of reading', async () => {
  const parts = spend.blocks.map((b) => Buffer.from(b, 'hex'));
  const from = { async blocks(a, b) { return new Uint8Array(Buffer.concat(parts.slice(a - 10, b - 9))); } };
  for (const step of [1, 2, 3]) {
    for (const opener of [null, await helpers(spend.causes)]) {
      const b = new Book({ counter: await loadCounter(wasm), server: from, causes: spend.causes, from: 10, step, opener });
      b.openNotes = async () => { for (const n of b.notes) if (n.gift) n.words = ''; }; // these payments have no full copy
      await b.readTo(12);
      const is = (cause, at) => { const c = b.count(cause, at); return [c.gifts, Number(c.heldZat)]; };
      const how = `${step} blocks at a time, ${opener ? 'with' : 'without'} helpers`;
      assert.deepEqual(is(1, 10), [1, 100000], how);
      assert.deepEqual(is(1, 11), [1, 70000], how); // 60,000 of change and 10,000 that it paid to itself
      assert.deepEqual(is(1, 12), [2, 120000], how);
      assert.deepEqual(is(2, 12), [1, 20000], how); // a gift from the other cause
    }
  }
});

test('the counting key that a cause publishes shows only the counted part, and gives the same books', async () => {
  const counter = await loadCounter(wasm);
  const causes = real.causes.map((c) => ({ ...c, key: counter.countingKey(c.key) }));
  for (const [i, c] of causes.entries()) {
    assert.match(c.key, /^uviewtest1[0-9a-z]+$/);
    assert.ok(c.key.length < real.causes[i].key.length / 2, `${c.key.length} of ${real.causes[i].key.length} letters`);
    assert.equal(counter.countingKey(c.key), c.key); // there is nothing left to take away
  }
  const [small, full] = [await book({ causes }), await book()];
  await small.readTo(real.to);
  await full.readTo(real.to);
  assert.equal(small.notes.length, 2);
  assert.deepEqual(small.notes, full.notes);
  assert.throws(() => counter.countingKey('uviewtest1qqqq'), /not a full viewing key/);
});

test('a wrong key, a broken block and a refused question say so in plain words', async () => {
  const counter = await loadCounter(wasm);
  assert.throws(() => counter.addKey('uviewtest1nothing'), /key/);
  counter.start(true);
  counter.addKey(real.causes[0].key);
  assert.throws(() => counter.scan(new Uint8Array([0, 0, 0, 0, 9, 1, 2])));
  const refuse = async () => new Response('', { status: 200, headers: { 'grpc-status': '8', 'grpc-message': 'too many questions' } });
  await assert.rejects(new LightServer({ url: 'https://x', fetch: refuse }).tip(), /too many questions/);
});

test('a sealed note without words gives an empty text', () => {
  assert.equal(noteWords(Uint8Array.from([0xf6, 0, 0])), '');
  assert.equal(noteWords(new Uint8Array(512)), '');
  assert.equal(noteWords(Uint8Array.from([0xc3, 0x28])), ''); // not text
});

test('the shelf keeps blocks through a restart, and drops the ones that the chain replaced', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-')), 'blocks.bin');
  const shelf = new Shelf(file, real.from);
  shelf.put(real.from, new Uint8Array(Buffer.concat([...frames.slice(0, 40), Buffer.from([0x80, 0, 0, 0, 1, 65])])));
  assert.equal(shelf.next, real.from + 40);
  assert.deepEqual(shelf.take(real.from + 3, real.from + 9), Buffer.concat(frames.slice(3, 10)));
  assert.equal(shelf.take(real.from + 39, real.from + 40), null);
  fs.appendFileSync(file, Buffer.from([0, 0, 0, 9, 9, 1])); // the computer stopped in the middle of a write
  const again = new Shelf(file, real.from);
  assert.equal(again.next, real.from + 40);
  again.put(real.from + 38, new Uint8Array(Buffer.concat(frames.slice(38, 50))));
  assert.deepEqual(again.take(real.from, real.from + 49), Buffer.concat(frames.slice(0, 50)));
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('the shelf cuts itself where a block stands twice or is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-'));
  const file = path.join(dir, 'blocks.bin');
  // Two keepers at once wrote this: blocks 0 to 29, then 28 and 29 again, then the rest.
  fs.writeFileSync(file, Buffer.concat([...frames.slice(0, 30), ...frames.slice(28)]));
  const shelf = new Shelf(file, real.from);
  assert.equal(shelf.next, real.from + 30);
  shelf.put(real.from + 30, new Uint8Array(Buffer.concat([...frames.slice(30, 35), ...frames.slice(36, 40)])));
  assert.equal(shelf.next, real.from + 35);
  shelf.put(real.from + 35, new Uint8Array(Buffer.concat(frames.slice(37, 40)))); // not what we asked for
  assert.equal(shelf.next, real.from + 35);
  assert.deepEqual(fs.readFileSync(file), Buffer.concat(frames.slice(0, 35)));
  fs.rmSync(dir, { recursive: true });
});

test('the shelf gets its missing blocks back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-'));
  const shelf = new Shelf(path.join(dir, 'blocks.bin'), real.from);
  shelf.put(real.from, new Uint8Array(Buffer.concat(frames.slice(0, 10))));
  await shelf.fill(real.from + 50, server(), 20);
  assert.deepEqual(shelf.take(real.from, real.from + 49), Buffer.concat(frames.slice(0, 50)));
  await assert.rejects(shelf.fill(real.from + 60, server(() => Buffer.alloc(0))), /did not send block/);
  fs.rmSync(dir, { recursive: true });
});

test('after one wrong answer in the middle, the next try counts right', async () => {
  let wrong = true;
  const s = server((b, from, to) => {
    if (!wrong || to < real.from + 30) return b;
    wrong = false;
    return Buffer.concat(frames.filter((_, i) => i !== 30 && i + real.from >= from && i + real.from <= to));
  });
  const b = await book({ server: s });
  await assert.rejects(b.readTo(real.to), /some blocks are missing/);
  await b.readTo(real.to);
  for (const want of real.accepted) assert.equal(b.count(want.cause).root, want.giftsRoot);
});

test('both ways of counting agree when a cause pays itself: that is not a gift', () => {
  const T = 'ab'.repeat(32);
  const n = countAt([
    { category: 'receive', txid: '11'.repeat(32), vout: 0, amount: 0.01, blockheight: 10 },
    { category: 'send', txid: T, vout: 0, amount: -0.004, fee: -0.0001, blockheight: 12 },
    { category: 'receive', txid: T, vout: 0, amount: 0.004, blockheight: 12 },
  ], 12);
  assert.equal(n.gifts, 1);
  assert.equal(n.heldZat, 990000n);
});
