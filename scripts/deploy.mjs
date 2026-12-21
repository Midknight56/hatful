// Puts a round on BNB Chain: the practice match token and the Hatful contract, with the causes
// from deployments/zcash-practice.json. Usage:
//   node scripts/deploy.mjs local        a local test chain (start it first: npx hardhat node)
//   node scripts/deploy.mjs bscTestnet   the BNB practice network (needs practice BNB for fees)
import fs from 'node:fs';
import { ethers } from 'ethers';
import { roles, networkOf, root } from '../server/config.mjs';
import { loadEnv } from '../server/env.mjs';

loadEnv();

const net = process.argv[2] || 'local';
const cfg = networkOf(net);
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
const r = roles(net, provider);
const zcash = JSON.parse(fs.readFileSync(root('deployments/zcash-practice.json'), 'utf8'));
const artifact = (name, dir = '') => JSON.parse(fs.readFileSync(root(`artifacts/contracts/${dir}${name}.sol/${name}.json`), 'utf8'));

const NAMES = ['Books for a school', 'A well for a village', 'Food for street cats'];
// The address form of each cause's Zcash wallet signing key. With it, a cause can move its payout
// by signing a text in its Zcash wallet. In the automated play through, cause 2 uses a key that
// is written in the test itself.
const TEST_SIGNER_KEY = '0x' + '11'.repeat(31) + '42';
const signersFile = root('deployments/practice-signers.json');
const signers = net === 'test' ? { cause2: ethers.computeAddress(new ethers.SigningKey(TEST_SIGNER_KEY).publicKey) }
  : fs.existsSync(signersFile) ? JSON.parse(fs.readFileSync(signersFile, 'utf8')) : {};
const DAY = 24 * 3600;

async function deploy(name, args) {
  const a = artifact(name);
  const c = await new ethers.ContractFactory(a.abi, a.bytecode, r.organizer).deploy(...args);
  await c.waitForDeployment();
  console.log(name, 'at', c.target);
  return c;
}

const balance = await provider.getBalance(r.organizer.address);
const needs = ethers.parseEther(cfg.needsCoins ?? '0');
if (balance === 0n || balance < needs) {
  console.error(`Not enough coins for fees on ${net}.`);
  console.error(`The organizer ${r.organizer.address} has ${ethers.formatEther(balance)} and needs ${cfg.needsCoins ?? 'some'}.`);
  process.exit(1);
}

const token = await deploy('PracticeZec', []);
const now = (await provider.getBlock('latest')).timestamp;
const hat = await deploy('Hatful', [
  token.target,
  cfg.closeHeight ?? zcash.birthday + 400000, // last Zcash block of the round
  now + (cfg.roundDays ?? 30) * DAY, // no new count after this time
  cfg.challengeSeconds,
  cfg.resolveSeconds,
  ethers.parseEther(cfg.bond),
  r.counters.map((c) => c.address),
  2,
]);
const block = await provider.getBlockNumber();

const causes = [];
for (let i = 0; i < zcash.causes.length; i++) {
  const z = zcash.causes[i];
  const keyHash = ethers.sha256(ethers.toUtf8Bytes(z.key));
  await (await hat.addCause(NAMES[i], keyHash, r.payouts[i].address, signers[z.wallet] ?? ethers.ZeroAddress)).wait();
  causes.push({ id: i + 1, name: NAMES[i], wallet: z.wallet, payout: r.payouts[i].address });
}

// On a real network the sponsor and the poster pay their own fees, so the organizer shares its coins.
if (net !== 'local' && net !== 'test') {
  const left = await provider.getBalance(r.organizer.address);
  for (const [who, share] of [[r.poster, 50n], [r.sponsor, 30n]]) {
    if ((await provider.getBalance(who.address)) === 0n) {
      await (await r.organizer.sendTransaction({ to: who.address, value: (left * share) / 100n })).wait();
      console.log('sent fee coins to', who.address);
    }
  }
}

const out = { network: net, chainId: cfg.chainId, hatful: hat.target, token: token.target, fromBlock: block, deployedAt: new Date().toISOString(), causes };
fs.mkdirSync(root('deployments'), { recursive: true });
fs.writeFileSync(root(`deployments/${net}.json`), JSON.stringify(out, null, 2) + '\n');
console.log('wrote deployments/' + net + '.json with', causes.length, 'causes');
