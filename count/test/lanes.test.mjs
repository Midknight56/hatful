import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLanes } from '../lanes.mjs';

/** Asks `n` questions at once and tells the most that ran at the same time. */
async function most(run, names) {
  let [now, top] = [0, 0];
  const order = [];
  await Promise.all(names.map((name, i) => run(name, async () => {
    top = Math.max(top, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now -= 1;
    order.push(i);
  })));
  return { top, order };
}

test('a few questions to one server go one after the other, in order', async () => {
  const { top, order } = await most(makeLanes(), Array(7).fill('a'));
  assert.equal(top, 1);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6]);
});

test('two servers do not wait for each other', async () => {
  assert.equal((await most(makeLanes(), ['a', 'b', 'a', 'b'])).top, 2);
});

test('a long queue opens more lanes, and never more than four', async () => {
  assert.equal((await most(makeLanes(), Array(12).fill('a'))).top, 2);
  assert.equal((await most(makeLanes(), Array(90).fill('a'))).top, 4);
});

test('a question that fails does not hold up the next one', async () => {
  const run = makeLanes();
  const [bad, good] = await Promise.allSettled([run('a', () => { throw new Error('no'); }), run('a', async () => 'yes')]);
  assert.equal(bad.reason.message, 'no');
  assert.equal(good.value, 'yes');
});
