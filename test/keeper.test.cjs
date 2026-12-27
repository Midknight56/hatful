const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const { ZEC, BOND, WINDOW, tally, setup } = require('./helpers.cjs');

// A cause account as the wallet server would list it.
const gift = (txid, amount, blockheight) => ({ category: 'receive', txid, vout: 0, amount, blockheight, blocktime: 1, memoStr: '' });
const TX = (n) => String(n).repeat(64).slice(0, 64);

describe('the keeper: counts gifts and keeps the round honest', () => {
  async function world() {
    const s = await setup();
    const { Keeper } = await import('../server/keeper.mjs');
    const { countAt } = await import('../count/gifts.mjs');
    const zcash = {
      tip: 100, payments: { cause1: [], cause2: [] },
      refresh: async () => zcash.tip,
      count: (id, height) => countAt(zcash.payments['cause' + id], height),
      waiting: (id) => zcash.payments['cause' + id].filter((e) => !(e.blockheight > 0)),
    };
    let now = await time.latest();
    const keeper = new Keeper({
      hat: s.hat, poster: s.poster, counters: s.counters,
      causes: [{ id: 1, name: 'Cause one' }, { id: 2, name: 'Cause two' }], zcash, clock: () => now,
    });
    const tick = async () => { now = await time.latest(); return keeper.tick(); };
    await s.hat.connect(s.sponsorA).lockMatch(1, 5n * ZEC);
    return { ...s, keeper, zcash, tick };
  }

  it('does nothing while no gift is in a block', async () => {
    const { tick, zcash, hat, keeper } = await world();
    zcash.payments.cause1 = [{ ...gift(TX(1), 0.5, 0), blockheight: undefined }]; // seen, not in a block yet
    expect(await tick()).to.have.length(0);
    expect(await hat.postTotal()).to.equal(0);
    expect(keeper.state.causes[0].seen.waiting).to.have.length(1);
  });

  it('posts a count when a gift is in a block, then makes it final, and the cause is paid', async () => {
    const { tick, zcash, hat, token, cause1, keeper } = await world();
    zcash.payments.cause1 = [gift(TX(1), 0.5, 100)];
    const did = await tick();
    expect(did.map((d) => d.what)[0]).to.match(/^post a count: 1 gifts, 50000000 zatoshi held at block 100/);
    expect(await tick()).to.have.length(0); // the challenge time is not over
    await time.increase(WINDOW);
    expect((await tick())[0].what).to.equal('make the count final');
    expect(await token.balanceOf(cause1.address)).to.equal(ZEC / 2n);
    expect(await tick()).to.have.length(0); // nothing new, so nothing is posted
    const view = keeper.state.causes[0];
    expect(view.chain.paid).to.equal(String(ZEC / 2n));
    expect(view.seen.list[0].height).to.be.at.most(view.chain.lastHeight);
  });

  it('posts again when the next gift comes in', async () => {
    const { tick, zcash, token, cause1 } = await world();
    zcash.payments.cause1 = [gift(TX(1), 0.5, 100)];
    await tick(); await time.increase(WINDOW); await tick();
    zcash.tip = 101;
    zcash.payments.cause1.push(gift(TX(2), 0.25, 101));
    expect((await tick())[0].what).to.match(/^post a count: 2 gifts, 75000000 zatoshi/);
    await time.increase(WINDOW); await tick();
    expect(await token.balanceOf(cause1.address)).to.equal((ZEC * 3n) / 4n);
  });

  it('fetches its own bonds from the contract when three are free', async () => {
    const { tick, zcash, hat, poster } = await world();
    zcash.payments.cause1 = [];
    for (let i = 1; i <= 3; i += 1) {
      zcash.tip = 99 + i;
      zcash.payments.cause1.push(gift(TX(i), 0.1, 99 + i));
      await tick();
      await time.increase(WINDOW);
      expect((await tick()).map((d) => d.what)).to.deep.equal(['make the count final', ...(i === 3 ? ['take the bonds back'] : [])]);
    }
    expect(await hat.bondOwed(poster.address)).to.equal(0);
  });

  it('challenges a count that is too high, and the liar loses the bond', async () => {
    const { tick, zcash, hat, token, cause1, stranger, poster } = await world();
    zcash.payments.cause1 = [gift(TX(1), 0.5, 100)];
    await hat.connect(stranger).postCount(1, tally(100, 4n * ZEC, 1), { value: BOND }); // a lie
    expect((await tick())[0].what).to.equal('challenge a count that does not match');
    expect((await tick())[0].what).to.equal("settle the challenge with the counters' count");
    expect(await token.balanceOf(cause1.address)).to.equal(ZEC / 2n); // the true count was used
    expect(await hat.bondOwed(poster.address)).to.equal(2n * BOND);
    expect(await hat.bondOwed(stranger.address)).to.equal(0);
  });

  it('throws out a count for a Zcash block that does not exist yet', async () => {
    const { tick, zcash, hat, token, cause1, stranger } = await world();
    zcash.payments.cause1 = [];
    await hat.connect(stranger).postCount(1, tally(999999, 4n * ZEC, 9), { value: BOND });
    expect((await tick())[0].what).to.equal('challenge a count that does not match');
    expect((await tick())[0].what).to.equal('throw out a count for a block that does not exist');
    expect(await token.balanceOf(cause1.address)).to.equal(0);
    expect((await hat.getCause(1)).waitingPost).to.equal(0);
  });

  it('lets an honest count by someone else become final without a fight', async () => {
    const { tick, zcash, hat, token, cause1, stranger, keeper } = await world();
    const { countAt, tallyOf } = await import('../count/gifts.mjs');
    zcash.payments.cause1 = [gift(TX(1), 0.5, 100)];
    const n = countAt(zcash.payments.cause1, 100);
    await hat.connect(stranger).postCount(1, tallyOf(n), { value: BOND });
    expect(await tick()).to.have.length(0);
    await time.increase(WINDOW);
    expect((await tick())[0].what).to.equal('make the count final');
    expect(await token.balanceOf(cause1.address)).to.equal(ZEC / 2n);
    expect(keeper.state.causes[0].chain.gifts).to.equal(1);
  });

  it("passes on BNB Chain's own words when ethers does not know the error", async () => {
    const { whyOf } = await import('../server/why.mjs');
    const odd = Object.assign(new Error('could not coalesce error (...)'), { code: 'UNKNOWN_ERROR', shortMessage: 'could not coalesce error', error: { code: -32000, message: 'the pool is full' } });
    expect(whyOf(odd)).to.equal('the pool is full');
    expect(whyOf({ code: 'CALL_EXCEPTION', reason: 'the round is over', shortMessage: 'x' })).to.equal('the round is over');
    expect(whyOf(new Error('no way out'))).to.equal('no way out');
  });
});
