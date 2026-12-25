// The giver's pass: "I gave to this cause", without saying which gift.
//
// 1. The giver's page makes a secret number and its mark (a number that anyone may see, and that
//    only the owner of the secret can explain). The mark goes into the sealed note of the gift.
// 2. A counter opens the notes and lists the marks in the order of the gifts. The fingerprint of
//    that list is a part of the count on BNB Chain.
// 3. Later the giver proves: "one mark in this list is mine", and the contract GiverPass gives a
//    pass to the address the giver names. The proof does not say which mark.
//
// The circuit and its files are Semaphore version 4 (open source, checked by outside experts).
import { Identity } from '@semaphore-protocol/identity';
import { Group } from '@semaphore-protocol/group';
import { AbiCoder, keccak256, toBeHex, ZeroHash } from 'ethers';

/** Steps in the tree that the proof files are made for: up to 65,536 gifts for one cause. */
export const DEPTH = 16;
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const MARK = /^hatful gift ([0-9a-f]{64})$/;

/** A new secret for one gift, with the words that go into the gift's sealed note. */
export function newPass(secret = toBeHex(BigInt('0x' + randomHex(32)), 32)) {
  const mark = new Identity(secret).commitment;
  return { secret, mark, note: 'hatful gift ' + toBeHex(mark, 32).slice(2) };
}

function randomHex(bytes) {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The mark in the words of a sealed note, or null when the note holds none. */
export function markIn(words) {
  const hit = MARK.exec(words ?? '');
  if (!hit) return null;
  const mark = BigInt('0x' + hit[1]);
  return mark > 0n && mark < FIELD ? mark : null;
}

/** All marks of a cause, in the order of its gifts. The gifts come from count/gifts.mjs. */
export const marksOf = (gifts) => gifts.map((g) => markIn(g.note)).filter((m) => m !== null);

/** The fingerprint of a list of marks, as it stands in the count (32 zero bytes when it is empty). */
export function passRoot(marks) {
  return marks.length ? toBeHex(new Group(marks).root, 32) : ZeroHash;
}

const small = (types, values) => BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(types, values))) >> 8n;

/**
 * Makes the proof. It takes one to three seconds and happens on the giver's own machine.
 * @param prover { groth16 } from snarkjs
 * @param files  { wasm, zkey }: paths, addresses or bytes of the two proof files
 * @returns what the contract GiverPass wants
 */
export async function provePass({ prover, files, secret, marks, chainId, round, causeId, holder }) {
  const me = new Identity(secret);
  const group = new Group(marks);
  const at = group.indexOf(me.commitment);
  if (at < 0) throw new Error('this gift is not in the count yet');
  const path = group.generateMerkleProof(at);
  const siblings = [...path.siblings, ...Array(DEPTH - path.siblings.length).fill(0n)];
  const scope = small(['string', 'uint256', 'address', 'uint32'], ["Hatful giver's pass", chainId, round, causeId]);
  const message = small(['address'], [holder]);
  const { proof, publicSignals } = await prover.groth16.fullProve({
    secret: me.secretScalar, merkleProofLength: path.siblings.length, merkleProofIndex: path.index, merkleProofSiblings: siblings,
    scope, message,
  }, files.wasm, files.zkey);
  return {
    causeId, holder, depth: DEPTH, root: BigInt(publicSignals[0]), mark: BigInt(publicSignals[1]),
    points: [proof.pi_a[0], proof.pi_a[1], proof.pi_b[0][1], proof.pi_b[0][0], proof.pi_b[1][1], proof.pi_b[1][0], proof.pi_c[0], proof.pi_c[1]],
  };
}
