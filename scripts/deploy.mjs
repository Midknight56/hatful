// Puts a round on BNB Chain: the practice match token and the Hatful contract, with the causes
// from deployments/zcash-practice.json. Usage:
//   node scripts/deploy.mjs local        a local test chain (start it first: npx hardhat node)
//   node scripts/deploy.mjs bscTestnet   the BNB practice network (needs practice BNB for fees)
import fs from 'node:fs';
import { ethers } from 'ethers';
import { roles, networkOf, root, providerOf } from '../server/config.mjs';
import { loadEnv } from '../server/env.mjs';
import { LIGHT_SERVERS, LightServer } from '../count/zcash.mjs';

loadEnv();

const net = process.argv[2] || 'local';
const cfg = networkOf(net);
const provider = providerOf(cfg);
const r = roles(net, provider);
const zcash = JSON.parse(fs.readFileSync(root('deployments/zcash-practice.json'), 'utf8'));
const artifact = (name, dir = 'contracts/') => JSON.parse(fs.readFileSync(root(`artifacts/${dir}${name}.sol/${name}.json`), 'utf8'));

const CAUSES = [{ name: 'Books for a school', art: 'books' }, { name: 'A well for a village', art: 'well' }, { name: 'Food for street cats', art: 'cat' }]; // art: a drawing in web/index.html
// The address form of each cause's Zcash wallet signing key. With it, a cause can move its payout
// by signing a text in its Zcash wallet. In the automated play through, cause 2 uses a key that
// is written in the test itself.
const TEST_SIGNER_KEY = '0x' + '11'.repeat(31) + '42';
const signersFile = root('deployments/practice-signers.json');
const signers = cfg.testKeys && net !== 'local' ? { cause2: ethers.computeAddress(new ethers.SigningKey(TEST_SIGNER_KEY).publicKey) }
  : fs.existsSync(signersFile) ? JSON.parse(fs.readFileSync(signersFile, 'utf8')) : {};
const DAY = 24 * 3600;

// The match token and the proof checker never change, so a new round uses those of the last round. The
// keeper keeps its entry in the public list of agents too.
const last = !cfg.testKeys && fs.existsSync(root(`deployments/${net}.json`)) ? JSON.parse(fs.readFileSync(root(`deployments/${net}.json`), 'utf8')) : {};
async function deployOnce(name, before, dir) {
  if (before && (await provider.getCode(before)) !== '0x') {
    console.log(name, 'is already at', before);
    return new ethers.Contract(before, artifact(name, dir).abi, r.organizer);
  }
  return deploy(name, [], dir);
}

async function deploy(name, args, dir) {
  const a = artifact(name, dir);
  const c = await new ethers.ContractFactory(a.abi, a.bytecode, r.organizer).deploy(...args);
  await c.waitForDeployment();
  console.log(name, 'at', c.target);
  return c;
}

const balance = await provider.getBalance(r.organizer.address);
// HATFUL_NEEDS and HATFUL_CAUSES let a round start small when there are few fee coins.
const needs = ethers.parseEther(process.env.HATFUL_NEEDS ?? cfg.needsCoins ?? '0');
const causeLimit = Number(process.env.HATFUL_CAUSES || 99);
if (balance === 0n || balance < needs) {
  console.error(`Not enough coins for fees on ${net}.`);
  console.error(`The organizer ${r.organizer.address} has ${ethers.formatEther(balance)} and needs ${ethers.formatEther(needs)}.`);
  process.exit(1);
}

const token = await deployOnce('PracticeZec', last.token);
console.log('fee coins left:', ethers.formatEther(await provider.getBalance(r.organizer.address)));
const now = (await provider.getBlock('latest')).timestamp;
// The round counts from this Zcash block on. On a real network that is the newest block of today.
const openHeight = Number(process.env.HATFUL_OPEN_HEIGHT)
  || (cfg.testKeys ? zcash.birthday : await new LightServer({ url: LIGHT_SERVERS[zcash.network] }).tip());
const hat = await deploy('Hatful', [
  token.target,
  openHeight,
  openHeight + 400000, // last Zcash block of the round. This practice round ends by time, long before it.
  now + (cfg.roundDays ?? 30) * DAY, // no new count after this time
  cfg.challengeSeconds,
  cfg.resolveSeconds,
  ethers.parseEther(cfg.bond),
  r.counters.map((c) => c.address),
  2,
]);
const checker = await deployOnce('SemaphoreVerifier', last.proofChecker, '@semaphore-protocol/contracts/base/');
const pass = await deploy('GiverPass', [hat.target, checker.target]);
const block = (await hat.deploymentTransaction().wait()).blockNumber;

const causes = [];
for (let i = 0; i < Math.min(zcash.causes.length, causeLimit); i++) {
  const z = zcash.causes[i];
  const keyHash = ethers.sha256(ethers.toUtf8Bytes(z.key));
  await (await hat.addCause(CAUSES[i].name, keyHash, r.payouts[i].address, signers[z.wallet] ?? ethers.ZeroAddress)).wait();
  causes.push({ id: i + 1, ...CAUSES[i], wallet: z.wallet, payout: r.payouts[i].address });
}

// On a real network the sponsor and the poster pay their own fees, so the organizer shares its coins.
if (!cfg.testKeys) {
  const left = await provider.getBalance(r.organizer.address);
  for (const [who, share] of [[r.poster, 50n], [r.sponsor, 30n]]) {
    if (left >= ethers.parseEther('0.0001') && (await provider.getBalance(who.address)) === 0n) {
      await (await r.organizer.sendTransaction({ to: who.address, value: (left * share) / 100n })).wait();
      console.log('sent fee coins to', who.address);
    }
  }
}

// The house sponsor gets practice tokens and allows the new round to take them. So a match that a
// visitor asks for is one transaction.
const purse = token.connect(r.sponsor);
const most = await purse.MAX_MINT();
if ((await purse.balanceOf(r.sponsor.address)) < most / 2n) await (await purse.mint(r.sponsor.address, most)).wait();
await (await purse.approve(hat.target, ethers.MaxUint256)).wait();

const out = { network: net, chainId: cfg.chainId, hatful: hat.target, token: token.target, pass: pass.target, proofChecker: checker.target, openHeight, fromBlock: block, deployedAt: new Date().toISOString(), causes, ...(last.agent && { agent: last.agent }) };
fs.mkdirSync(root('deployments'), { recursive: true });
fs.writeFileSync(root(`deployments/${net}.json`), JSON.stringify(out, null, 2) + '\n');
console.log('wrote deployments/' + net + '.json with', causes.length, 'causes');
