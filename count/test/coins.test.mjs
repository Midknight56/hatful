// The keeper pays the fees of BNB Chain. When its coins run low, passes wait and the counts go on.
// When they are gone, the page says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { Round } from '../../server/round.mjs';

async function roundWith(coins, feeGwei = '0.05') {
  const round = new Round({
    chain: { hatful: ethers.ZeroAddress, pass: ethers.ZeroAddress, causes: [{ id: 1, wallet: 'one' }] }, zcashFile: { causes: [{ wallet: 'one' }] },
    cfg: { feeGwei }, abis: { hatful: [], pass: [] }, zcash: {}, mixnet: null, dataFile: 'no such file', log() {},
    provider: { getBalance: async () => ethers.parseEther(coins) }, who: { poster: { address: ethers.ZeroAddress }, counters: [] },
  });
  round.keeper.state.rules = { bond: String(ethers.parseEther('0.00001')) };
  await round.lookAtCoins();
  return round;
}
const askForPass = (round) => round.jobs.pass({ causeId: 1, holder: 'not an address' }).then(() => 'taken', (e) => e.message);

test('with coins for many counts there is no word about it, and passes are given', async () => {
  const round = await roundWith('0.01');
  assert.equal(round.view().problem, null);
  assert.equal(await askForPass(round), 'that is not a BNB Chain address'); // it got past the check of the coins
});

test('with coins for two counts, passes wait and the counts go on', async () => {
  const round = await roundWith('0.00007');
  assert.equal(round.countsLeft, 2);
  assert.equal(round.view().problem, null);
  assert.match(await askForPass(round), /saves its last coins for the counts/);
});

test('with no coins left the page says it, and says that the gifts are safe', async () => {
  const round = await roundWith('0.00002');
  assert.match(round.view().problem, /waits for practice coins.*Every gift is safe/);
});

test('on a test chain the coins never end', async () => {
  assert.equal((await roundWith('0', null)).countsLeft, Infinity);
});
