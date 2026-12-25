// The gift list of one cause, and its fingerprint.
//
// A count is four numbers that anyone can work out again from the cause's public counting key:
//   height   the Zcash block the count was taken at
//   heldZat  the balance the cause held at that block, in zatoshi (1 ZEC = 100,000,000 zatoshi)
//   gifts    how many gifts arrived up to that block
//   root     one fingerprint (a Merkle root) of all those gifts
//
// The same rules are in contracts/Hatful.sol and in counter/src/lib.rs. Change them everywhere or nowhere.
import { AbiCoder, ZeroHash, concat, keccak256 } from 'ethers';
import { marksOf, passRoot } from './passes.mjs';

const coder = AbiCoder.defaultAbiCoder();

/** Whole zatoshi from an amount in ZEC, as a number or as text. Exact: no rounding errors. */
export function toZat(amount) {
  const text = typeof amount === 'number' ? amount.toFixed(8) : String(amount).trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,8}))?$/.exec(text);
  if (!m) throw new Error('not an amount: ' + amount);
  const zat = BigInt(m[2]) * 100000000n + BigInt((m[3] || '').padEnd(8, '0'));
  return m[1] ? -zat : zat;
}

/** Amount in ZEC as text, from zatoshi. */
export function fromZat(zat) {
  const v = BigInt(zat);
  const sign = v < 0n ? '-' : '';
  const a = v < 0n ? -v : v;
  const frac = (a % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return sign + (a / 100000000n).toString() + (frac ? '.' + frac : '');
}

/** The fingerprint of one gift. Matches `giftCounted` in the contract. */
export function giftLeaf({ txid, index, zat }) {
  const id = txid.startsWith('0x') ? txid : '0x' + txid;
  return keccak256(keccak256(coder.encode(['bytes32', 'uint32', 'uint64'], [id, index, zat])));
}

function pair(a, b) {
  return BigInt(a) <= BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

function levels(leaves) {
  // Sorting first makes the fingerprint the same for everyone, whatever order they read the gifts in.
  const out = [[...new Set(leaves)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))];
  while (out[out.length - 1].length > 1) {
    const row = out[out.length - 1];
    const next = [];
    for (let i = 0; i < row.length; i += 2) next.push(i + 1 < row.length ? pair(row[i], row[i + 1]) : row[i]);
    out.push(next);
  }
  return out;
}

/** One fingerprint for a whole list of gift fingerprints. An empty list gives 32 zero bytes. */
export function merkleRoot(leaves) {
  if (leaves.length === 0) return ZeroHash;
  const all = levels(leaves);
  return all[all.length - 1][0];
}

/** The short proof that one gift is inside the list. Null if it is not. */
export function merkleProof(leaves, leaf) {
  const all = levels(leaves);
  let i = all[0].indexOf(leaf);
  if (i < 0) return null;
  const proof = [];
  for (let l = 0; l < all.length - 1; l++) {
    const row = all[l];
    const other = i % 2 === 0 ? i + 1 : i - 1;
    if (other < row.length) proof.push(row[other]);
    i = Math.floor(i / 2);
  }
  return proof;
}

/** Puts the gifts in the one order that everyone uses, and takes their fingerprint. */
function finish(height, heldZat, gifts) {
  const list = gifts.sort((a, b) => a.height - b.height || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.index - b.index));
  const leaves = list.map(giftLeaf);
  const marks = marksOf(list);
  return { height, heldZat, gifts: list.length, root: merkleRoot(leaves), passRoot: passRoot(marks), list, leaves, marks };
}

/** The part of a count that goes to BNB Chain. */
export const tallyOf = ({ height, heldZat, gifts, root, passRoot }) => ({ height, heldZat, gifts, root, passRoot });

/** True when two counts say the same. They may come from the contract or from count/zcash.mjs. */
export const sameTally = (a, b) => ['height', 'heldZat', 'gifts'].every((k) => BigInt(a[k]) === BigInt(b[k])) && a.root === b.root && a.passRoot === b.passRoot;

/**
 * The count of one cause at one Zcash block, from the notes that its counting key opened.
 * @param notes  what count/zcash.mjs found for this cause (gift, txid, index, zat, height, spentAt)
 * @param height count everything that is in a block at or below this height
 */
export function countNotes(notes, height) {
  const h = Number(height);
  const inTime = notes.filter((n) => n.height <= h);
  const held = inTime.reduce((sum, n) => (n.spentAt <= h ? sum : sum + BigInt(n.zat)), 0n);
  const gifts = inTime.filter((n) => n.gift)
    .map((n) => ({ txid: n.txid, index: n.index, zat: BigInt(n.zat), height: n.height, time: n.time ?? null, note: n.words ?? '' }));
  return finish(h, held, gifts);
}

/**
 * The same count, worked out from the payment list of a wallet server that holds the same key.
 * It is the second opinion: another program, written by other people, reads the same chain.
 * @param entries the cause account's payments, in the shape the wallet server lists them
 *                (category 'receive' or 'send', amount, fee, blockheight, txid, vout, memoStr).
 * @param height  count everything that is in a block at or below this height.
 */
export function countAt(entries, height) {
  const h = Number(height);
  const inTime = entries.filter((e) => Number.isInteger(e.blockheight) && e.blockheight > 0 && e.blockheight <= h);
  // What a cause pays to itself comes back to it. That is not a gift.
  const own = new Set(inTime.filter((e) => e.category === 'send').map((e) => e.txid));
  const seen = new Set();
  const feeSeen = new Set();
  const gifts = [];
  let held = 0n;
  for (const e of inTime) {
    if (e.category === 'receive') {
      const id = e.txid + ':' + (e.vout ?? 0);
      if (seen.has(id)) continue;
      seen.add(id);
      const zat = toZat(e.amount);
      held += zat;
      if (zat > 0n && !own.has(e.txid)) gifts.push({ txid: e.txid, index: e.vout ?? 0, zat, height: e.blockheight, time: e.blocktime ?? null, note: e.memoStr ?? '' });
    } else if (e.category === 'send') {
      // Money that left. The amount is negative. A payment to many people lists its fee once per
      // person, so the fee is taken once per transaction.
      held += toZat(e.amount);
      if (e.fee !== undefined && !feeSeen.has(e.txid)) {
        feeSeen.add(e.txid);
        held += toZat(e.fee);
      }
    }
  }
  if (held < 0n) throw new Error('the list is not complete: more left the account than came in');
  return finish(h, held, gifts);
}
