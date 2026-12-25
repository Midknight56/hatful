// Posts a WRONG count on purpose, to see what a round does with a liar. It says that a cause got
// more gifts than it did. The keeper counts for itself, objects, and the two counters settle it.
// The wrong poster loses the bond. Practice chains only.
// Usage: node scripts/wrong-count.mjs bscTestnet [cause id] [gifts more than the truth]
import fs from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv } from '../server/env.mjs';
import { networkOf, roles, providerOf } from '../server/config.mjs';

loadEnv();
const [net = 'bscTestnet', cause = '3', more = '9'] = process.argv.slice(2);
const cfg = networkOf(net);
if (cfg.chainId === 56) throw new Error('This script is for practice chains.');
const provider = providerOf(cfg);
const { sponsor } = roles(net, provider);
const d = JSON.parse(fs.readFileSync(`deployments/${net}.json`, 'utf8'));
const { abi } = JSON.parse(fs.readFileSync('artifacts/contracts/Hatful.sol/Hatful.json', 'utf8'));
const hatful = new ethers.Contract(d.hatful, abi, sponsor);
const board = await hatful.board();
const on = board.causes[Number(cause) - 1];
const at = on.lastHeight > board.openHeight ? on.lastHeight : board.openHeight;
const lie = {
  height: at + 1n, heldZat: on.peakHeld + BigInt(more) * 100000n, gifts: on.gifts + BigInt(more),
  root: ethers.id('not a real list of gifts'), passRoot: ethers.ZeroHash,
};
const tx = await hatful.postCount(cause, lie, { value: board.bond, ...(cfg.feeGwei ? { gasPrice: ethers.parseUnits(cfg.feeGwei, 'gwei') } : {}) });
const receipt = await tx.wait();
console.log(`cause ${cause}: posted ${lie.gifts} gifts, the truth on chain is ${on.gifts}. ${receipt.hash}`);
