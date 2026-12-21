import test from 'node:test';
import assert from 'node:assert/strict';
import { ZeroHash } from 'ethers';
import { countAt, fromZat, giftLeaf, merkleProof, merkleRoot, toZat } from '../gifts.mjs';

// Two real payments of the practice wallet, as the wallet server listed them on 21 Dec 2026.
const REAL = [
  { category: 'receive', amount: 0.02, blockheight: 4770411, blocktime: 1797884130, confirmations: 405, memoStr: 'practice gift 7F3K',
    txid: 'a54bd707b8c838664fd42de4f032b022c0a0bd07ee9ceeded16051e09317caae', vout: 1 },
  { category: 'send', amount: -0.005, fee: -0.0001, blockheight: 4770454, blocktime: 1797885044, confirmations: 362,
    txid: '6bc481d00c5d6d703aa67364e0640598a4d34a90641c7ead93be8973472b50b7', vout: 1 },
];

test('amounts turn into whole zatoshi with no rounding error', () => {
  assert.equal(toZat(0.02), 2000000n);
  assert.equal(toZat(-0.0001), -10000n);
  assert.equal(toZat('0.00000001'), 1n);
  assert.equal(toZat(0.1 + 0.2), 30000000n); // 0.30000000000000004 as a number
  assert.equal(toZat('21000000'), 2100000000000000n);
  assert.throws(() => toZat('1.123456789'));
  assert.throws(() => toZat('abc'));
  assert.equal(fromZat(1490000n), '0.0149');
  assert.equal(fromZat(0n), '0');
});

test('the held balance of the real practice wallet matches what the wallet server reported (0.0149)', () => {
  const n = countAt(REAL, 4770815);
  assert.equal(fromZat(n.heldZat), '0.0149');
  assert.equal(n.gifts, 1);
  assert.equal(n.list[0].note, 'practice gift 7F3K');
});

test('a count at an earlier block leaves later payments out', () => {
  assert.equal(countAt(REAL, 4770411).heldZat, 2000000n);
  assert.equal(countAt(REAL, 4770410).gifts, 0);
  assert.equal(countAt(REAL, 4770410).root, ZeroHash);
});

test('a payment that is not in a block yet is not counted', () => {
  const waiting = { category: 'receive', amount: 0.5, txid: '11'.repeat(32), vout: 0 };
  assert.equal(countAt([...REAL, waiting, { ...waiting, blockheight: 0 }, { ...waiting, blockheight: -1 }], 9999999).gifts, 1);
});

test('the same payment listed twice is one gift, and a fee is taken once for each transaction', () => {
  const twice = countAt([REAL[0], REAL[0]], 4770815);
  assert.equal(twice.gifts, 1);
  assert.equal(twice.heldZat, 2000000n);
  const toTwoPeople = [REAL[0],
    { category: 'send', amount: -0.001, fee: -0.0001, blockheight: 4770500, txid: '22'.repeat(32), vout: 0 },
    { category: 'send', amount: -0.002, fee: -0.0001, blockheight: 4770500, txid: '22'.repeat(32), vout: 1 }];
  assert.equal(countAt(toTwoPeople, 4770815).heldZat, 2000000n - 100000n - 200000n - 10000n);
});

test('a list where more left than came in is refused', () => {
  assert.throws(() => countAt([REAL[1]], 4770815), /not complete/);
});

test('the fingerprint of the gifts does not depend on the order they were read in', () => {
  const gifts = [1, 2, 3, 4, 5].map((i) => ({ txid: String(i).repeat(64), index: i, zat: BigInt(i) * 1000n }));
  const leaves = gifts.map(giftLeaf);
  const root = merkleRoot(leaves);
  assert.equal(merkleRoot([...leaves].reverse()), root);
  assert.equal(merkleRoot([leaves[3], leaves[0], leaves[4], leaves[1], leaves[2]]), root);
  assert.notEqual(merkleRoot(leaves.slice(1)), root);
  assert.equal(merkleRoot([]), ZeroHash);
  assert.equal(merkleRoot([leaves[0]]), leaves[0]);
});

test('each gift has a proof, and a gift that is not in the list has none', () => {
  for (const size of [1, 2, 3, 4, 5, 8, 13]) {
    const leaves = Array.from({ length: size }, (_, i) => giftLeaf({ txid: (i + 10).toString(16).padStart(64, '0'), index: 0, zat: 5n }));
    for (const leaf of leaves) assert.ok(Array.isArray(merkleProof(leaves, leaf)), `size ${size}`);
  }
  assert.equal(merkleProof([giftLeaf({ txid: '33'.repeat(32), index: 0, zat: 1n })], giftLeaf({ txid: '44'.repeat(32), index: 0, zat: 1n })), null);
});

test('changing the amount, the output number or the payment id changes the gift fingerprint', () => {
  const g = { txid: 'a54bd707b8c838664fd42de4f032b022c0a0bd07ee9ceeded16051e09317caae', index: 1, zat: 2000000n };
  const leaf = giftLeaf(g);
  assert.notEqual(giftLeaf({ ...g, zat: 2000001n }), leaf);
  assert.notEqual(giftLeaf({ ...g, index: 0 }), leaf);
  assert.notEqual(giftLeaf({ ...g, txid: 'b' + g.txid.slice(1) }), leaf);
  assert.equal(giftLeaf({ ...g, txid: '0x' + g.txid }), leaf);
});
