// Where things are, and who signs what. No secret is written in this file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = (p = '') => path.join(here, '..', p);

// A test chain on this computer. Its keys are the public test keys every developer knows.
const TEST = { chainId: 31337, testKeys: true, challengeSeconds: 4, resolveSeconds: 600, bond: '0.001', explorer: null, label: 'Local test chain', coin: 'ETH' };
const NETWORKS = {
  local: { ...TEST, rpc: 'http://127.0.0.1:8545', challengeSeconds: 20 },
  // The same, on other ports, for the three automated play-throughs in the folder e2e/.
  test: { ...TEST, rpc: 'http://127.0.0.1:8546' },
  recorded: { ...TEST, rpc: 'http://127.0.0.1:8547' },
  relayed: { ...TEST, rpc: 'http://127.0.0.1:8549' },
  // A local chain that is treated like a real network: keys from the keys file, fee sharing, the
  // small bond. It is for a rehearsal before the first run on the BNB practice network.
  rehearsal: { rpc: 'http://127.0.0.1:8548', chainId: 31337, challengeSeconds: 5, resolveSeconds: 600, bond: '0.00001', needsCoins: '0.0012', explorer: null, label: 'Local rehearsal chain', coin: 'ETH' },
  // The BNB practice network. Coins there have no value.
  bscTestnet: {
    rpc: process.env.BSC_TESTNET_RPC || 'https://bsc-testnet-rpc.publicnode.com', chainId: 97,
    challengeSeconds: 120, resolveSeconds: 3600, bond: '0.00001', explorer: 'https://testnet.bscscan.com', label: 'BNB Smart Chain Testnet', coin: 'tBNB',
    // The lowest fee price that this chain takes (seen on 25 Dec 2026: 0.05 is mined at once, 0.03 is not).
    feeGwei: '0.05',
    // Putting a round on the chain takes about 11 million gas the first time, and 7 million after that.
    needsCoins: '0.0006',
  },
};

export function networkOf(name) {
  const n = NETWORKS[name];
  if (!n) throw new Error('unknown network: ' + name);
  return { name, ...n };
}

/** The way to a chain. Where a fee price is set, every transaction pays that price. */
export function providerOf(cfg) {
  const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
  if (cfg.feeGwei) {
    const price = ethers.parseUnits(cfg.feeGwei, 'gwei');
    provider.getFeeData = async () => new ethers.FeeData(price, null, null);
  }
  return provider;
}

const TEST_WORDS = 'test test test test test test test test test test test junk';

function keysFromFile() {
  // On a real network the keys come from a file outside this repo. One private key per line:
  // organizer, sponsor, poster, three counters, three payout addresses (9 lines).
  const file = process.env.HATFUL_KEYS_FILE;
  if (!file) throw new Error('set HATFUL_KEYS_FILE to a file with the 9 practice keys (see docs/RUN.md)');
  const keys = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^0x[0-9a-fA-F]{64}$/.test(l));
  if (keys.length < 9) throw new Error('the keys file needs 9 private keys, one per line');
  return keys;
}

/** The signers of each job in a practice round. */
export function roles(net, provider) {
  const wallet = (i) => {
    if (networkOf(net).testKeys) return ethers.HDNodeWallet.fromPhrase(TEST_WORDS, '', `m/44'/60'/0'/0/${i}`).connect(provider);
    return new ethers.Wallet(keysFromFile()[i], provider);
  };
  const managed = (i) => new ethers.NonceManager(wallet(i));
  const withAddress = (i) => Object.assign(managed(i), { address: wallet(i).address });
  return {
    organizer: withAddress(0),
    sponsor: withAddress(1),
    poster: withAddress(2),
    counters: [3, 4, 5].map((i) => wallet(i)),
    payouts: [6, 7, 8].map((i) => wallet(i)),
  };
}

export function loadRound(net) {
  const file = root(`deployments/${net}.json`);
  if (!fs.existsSync(file)) throw new Error(`no round on ${net} yet. Run: node scripts/deploy.mjs ${net}`);
  const chain = JSON.parse(fs.readFileSync(file, 'utf8'));
  const zcash = JSON.parse(fs.readFileSync(root('deployments/zcash-practice.json'), 'utf8'));
  const abi = (name) => JSON.parse(fs.readFileSync(root(`artifacts/contracts/${name}.sol/${name}.json`), 'utf8')).abi;
  return { chain, zcash, abis: { hatful: abi('Hatful'), token: abi('PracticeZec'), pass: abi('GiverPass') } };
}
