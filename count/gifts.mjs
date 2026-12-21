// The gift list of one cause, and its fingerprint.
//
// A count is four numbers that anyone can work out again from the cause's public counting key:
//   height   the Zcash block the count was taken at
//   heldZat  the balance the cause held at that block, in zatoshi (1 ZEC = 100,000,000 zatoshi)
//   gifts    how many gifts arrived up to that block
//   root     one fingerprint (a Merkle root) of all those gifts
//
// The same rules are in contracts/Hatful.sol. Change them in both places or in neither.
import { AbiCoder, ZeroHash, concat, keccak256 } from 'ethers';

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

/**
 * Work out the count of one cause at one Zcash block.
 * @param entries the cause account's payments, in the shape the wallet server lists them
 *                (category 'receive' or 'send', amount, fee, blockheight, txid, vout, memoStr).
 * @param height  count everything that is in a block at or below this height.
 */
export function countAt(entries, height) {
  const h = Number(height);
  const inTime = entries.filter((e) => Number.isInteger(e.blockheight) && e.blockheight > 0 && e.blockheight <= h);
  const gifts = new Map();
  const feeSeen = new Set();
  let held = 0n;
  for (const e of inTime) {
    if (e.category === 'receive') {
      const id = e.txid + ':' + (e.vout ?? 0);
      if (gifts.has(id)) continue;
      const zat = toZat(e.amount);
      held += zat;
      gifts.set(id, { txid: e.txid, index: e.vout ?? 0, zat, height: e.blockheight, time: e.blocktime ?? null, note: e.memoStr ?? '' });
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
  const list = [...gifts.values()].sort((a, b) => a.height - b.height || (a.txid < b.txid ? -1 : 1) || a.index - b.index);
  const leaves = list.map(giftLeaf);
  return { height: h, heldZat: held, gifts: list.length, root: merkleRoot(leaves), list, leaves };
}
