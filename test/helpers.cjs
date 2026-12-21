const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');

const ZEC = 100000000n;
const BOND = ethers.parseEther('0.001');
const WINDOW = 600;
const RESOLVE = 3600;
const CLOSE_HEIGHT = 5000000n;
const WEEK = 7 * 24 * 3600;

const keyHash = (text) => ethers.sha256(ethers.toUtf8Bytes(text));

async function setup({ zSigner = ethers.ZeroAddress } = {}) {
  const [organizer, sponsorA, sponsorB, cause1, cause2, poster, challenger, stranger, c1, c2, c3] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory('PracticeZec')).deploy();
  const deadline = (await time.latest()) + WEEK;
  const counters = [c1, c2, c3];
  const hat = await (await ethers.getContractFactory('Hatful')).deploy(
    token.target, CLOSE_HEIGHT, deadline, WINDOW, RESOLVE, BOND, counters.map((c) => c.address), 2,
  );
  await hat.addCause('Cause one', keyHash('uviewtest1one'), cause1.address, zSigner);
  await hat.addCause('Cause two', keyHash('uviewtest1two'), cause2.address, ethers.ZeroAddress);
  for (const s of [sponsorA, sponsorB]) {
    await token.mint(s.address, 10n * ZEC);
    await token.connect(s).approve(hat.target, ethers.MaxUint256);
  }
  return { organizer, sponsorA, sponsorB, cause1, cause2, poster, challenger, stranger, counters, token, hat, deadline };
}

/** Post a count and wait until it is final. Returns the post id. */
async function accept(hat, poster, causeId, height, heldZat, gifts = 0, root = ethers.ZeroHash) {
  await hat.connect(poster).postCount(causeId, height, heldZat, gifts, root, { value: BOND });
  const id = await hat.postTotal();
  await time.increase(WINDOW);
  await hat.finalize(id);
  return id;
}

async function domain(hat) {
  const { chainId } = await ethers.provider.getNetwork();
  return { name: 'Hatful', version: '1', chainId, verifyingContract: hat.target };
}

const sortBySigner = (pairs) => pairs.sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)).map((p) => p.sig);

/** Counter signatures for a count, sorted the way the contract wants them. */
async function signCount(hat, signers, causeId, height, heldZat, gifts, root) {
  const types = { Count: [
    { name: 'causeId', type: 'uint32' }, { name: 'height', type: 'uint64' }, { name: 'heldZat', type: 'uint64' },
    { name: 'gifts', type: 'uint32' }, { name: 'root', type: 'bytes32' },
  ] };
  const d = await domain(hat);
  const pairs = [];
  for (const s of signers) pairs.push({ address: s.address, sig: await s.signTypedData(d, types, { causeId, height, heldZat, gifts, root }) });
  return sortBySigner(pairs);
}

async function signReject(hat, signers, postId) {
  const d = await domain(hat);
  const pairs = [];
  for (const s of signers) pairs.push({ address: s.address, sig: await s.signTypedData(d, { Reject: [{ name: 'postId', type: 'uint64' }] }, { postId }) });
  return sortBySigner(pairs);
}

/** Sign a text the way a Zcash wallet does. Returns the 65 byte signature. */
function zcashSign(privateKey, message, { compressed = true } = {}) {
  const pre = Buffer.from('Zcash Signed Message:\n');
  const msg = Buffer.from(message, 'utf8');
  const payload = Buffer.concat([Buffer.from([pre.length]), pre, Buffer.from([msg.length]), msg]);
  const digest = ethers.sha256(ethers.sha256(payload));
  const sig = new ethers.SigningKey(privateKey).sign(digest);
  return ethers.concat([new Uint8Array([(compressed ? 31 : 27) + sig.yParity]), sig.r, sig.s]);
}

const zcashAddressOf = (privateKey) => ethers.computeAddress(new ethers.SigningKey(privateKey).publicKey);

module.exports = { ZEC, BOND, WINDOW, RESOLVE, CLOSE_HEIGHT, WEEK, keyHash, setup, accept, signCount, signReject, zcashSign, zcashAddressOf };
