const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const { ZEC, BOND, WINDOW, RESOLVE, CLOSE_HEIGHT, WEEK, keyHash, setup, accept, signCount, signReject, zcashSign, zcashAddressOf } = require('./helpers.cjs');

describe('Hatful: a locked match that hidden gifts unlock', () => {
  describe('setting up a round', () => {
    it('refuses a match token that does not have 8 decimals, like ZEC has', async () => {
      const [a] = await ethers.getSigners();
      const Wrong = await ethers.getContractFactory('TestToken18');
      const wrong = await Wrong.deploy();
      const Hatful = await ethers.getContractFactory('Hatful');
      await expect(Hatful.deploy(wrong.target, CLOSE_HEIGHT, (await time.latest()) + WEEK, WINDOW, RESOLVE, BOND, [a.address], 1))
        .to.be.revertedWith('match token must have 8 decimals');
    });

    it('lets only the organizer add a cause, and needs its counting key and payout address', async () => {
      const { hat, stranger, cause1 } = await setup();
      await expect(hat.connect(stranger).addCause('x', keyHash('k'), cause1.address, ethers.ZeroAddress)).to.be.revertedWith('only the organizer');
      await expect(hat.addCause('x', ethers.ZeroHash, cause1.address, ethers.ZeroAddress)).to.be.revertedWith('counting key is missing');
      await expect(hat.addCause('x', keyHash('k'), ethers.ZeroAddress, ethers.ZeroAddress)).to.be.revertedWith('payout address is missing');
      expect(await hat.causeCount()).to.equal(2);
      expect((await hat.getCause(1)).keyHash).to.equal(keyHash('uviewtest1one'));
    });

    it('locks a sponsor\'s match inside the contract', async () => {
      const { hat, token, sponsorA } = await setup();
      await expect(hat.connect(sponsorA).lockMatch(1, 2n * ZEC)).to.emit(hat, 'MatchLocked').withArgs(1, sponsorA.address, 2n * ZEC, 2n * ZEC);
      expect(await token.balanceOf(hat.target)).to.equal(2n * ZEC);
      expect(await hat.contributed(1, sponsorA.address)).to.equal(2n * ZEC);
      await expect(hat.connect(sponsorA).lockMatch(9, ZEC)).to.be.revertedWith('no such cause');
      await expect(hat.connect(sponsorA).lockMatch(1, 0)).to.be.revertedWith('nothing to lock');
    });
  });

  describe('a count unlocks the match', () => {
    it('pays the cause one for one when a count becomes final', async () => {
      const { hat, token, sponsorA, cause1, poster } = await setup();
      await hat.connect(sponsorA).lockMatch(1, 2n * ZEC);
      await hat.connect(poster).postCount(1, 4770500, ZEC / 2n, 3, ethers.ZeroHash, { value: BOND });
      expect(await token.balanceOf(cause1.address)).to.equal(0);
      await expect(hat.finalize(1)).to.be.revertedWith('the challenge time is not over');
      await time.increase(WINDOW);
      await expect(hat.finalize(1)).to.emit(hat, 'MatchPaid').withArgs(1, cause1.address, ZEC / 2n, ZEC / 2n);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC / 2n);
      expect(await hat.unlocked(1)).to.equal(ZEC / 2n);
      expect((await hat.getCause(1)).gifts).to.equal(3);
    });

    it('never pays more than the sponsors locked', async () => {
      const { hat, token, sponsorA, cause1, poster } = await setup();
      await hat.connect(sponsorA).lockMatch(1, ZEC);
      await accept(hat, poster, 1, 4770500, 5n * ZEC);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      // A sponsor who locks more later pays for gifts that are already counted.
      await hat.connect(sponsorA).lockMatch(1, 3n * ZEC);
      expect(await token.balanceOf(cause1.address)).to.equal(4n * ZEC);
    });

    it('does not let a cause send one coin round and round', async () => {
      const { hat, token, sponsorA, cause1, poster } = await setup();
      await hat.connect(sponsorA).lockMatch(1, 5n * ZEC);
      await accept(hat, poster, 1, 100, ZEC); // holds 1
      await accept(hat, poster, 1, 200, 0n); // the coin left
      await accept(hat, poster, 1, 300, ZEC); // the same coin came back
      await accept(hat, poster, 1, 400, 0n);
      await accept(hat, poster, 1, 500, ZEC);
      // Three arrivals of 1 ZEC, but the cause never held more than 1.
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      expect((await hat.getCause(1)).peakHeld).to.equal(ZEC);
    });

    it('keeps each cause\'s match apart', async () => {
      const { hat, token, sponsorA, sponsorB, cause1, cause2, poster } = await setup();
      await hat.connect(sponsorA).lockMatch(1, ZEC);
      await hat.connect(sponsorB).lockMatch(2, 4n * ZEC);
      await accept(hat, poster, 1, 100, 9n * ZEC);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      expect(await token.balanceOf(cause2.address)).to.equal(0);
      expect(await token.balanceOf(hat.target)).to.equal(4n * ZEC);
    });
  });

  describe('posting rules', () => {
    it('needs the exact bond, a newer block, a block inside the round and one count at a time', async () => {
      const { hat, poster } = await setup();
      await expect(hat.connect(poster).postCount(1, 100, 1, 0, ethers.ZeroHash, { value: BOND - 1n })).to.be.revertedWith('send the exact bond');
      await expect(hat.connect(poster).postCount(1, CLOSE_HEIGHT + 1n, 1, 0, ethers.ZeroHash, { value: BOND })).to.be.revertedWith('after the close of the round');
      await hat.connect(poster).postCount(1, 100, 1, 0, ethers.ZeroHash, { value: BOND });
      await expect(hat.connect(poster).postCount(1, 101, 1, 0, ethers.ZeroHash, { value: BOND })).to.be.revertedWith('another count is not settled yet');
      await time.increase(WINDOW);
      await hat.finalize(1);
      await expect(hat.connect(poster).postCount(1, 100, 2, 0, ethers.ZeroHash, { value: BOND })).to.be.revertedWith('an older count is already accepted');
      await hat.connect(poster).postCount(1, 101, 2, 0, ethers.ZeroHash, { value: BOND });
    });

    it('gives the poster the bond back when nobody challenges', async () => {
      const { hat, poster } = await setup();
      await accept(hat, poster, 1, 100, 1);
      expect(await hat.bondOwed(poster.address)).to.equal(BOND);
      await expect(hat.connect(poster).withdrawBond()).to.changeEtherBalance(poster, BOND);
      await expect(hat.connect(poster).withdrawBond()).to.be.revertedWith('nothing to take out');
    });
  });

  describe('a challenge', () => {
    async function challenged(heldPosted) {
      const s = await setup();
      await s.hat.connect(s.sponsorA).lockMatch(1, 5n * ZEC);
      await s.hat.connect(s.poster).postCount(1, 100, heldPosted, 2, ethers.ZeroHash, { value: BOND });
      await s.hat.connect(s.challenger).challenge(1, { value: BOND });
      return s;
    }

    it('can only happen inside the challenge time, with the bond', async () => {
      const { hat, poster, challenger } = await setup();
      await hat.connect(poster).postCount(1, 100, 1, 0, ethers.ZeroHash, { value: BOND });
      await expect(hat.connect(challenger).challenge(1, { value: 0 })).to.be.revertedWith('send the exact bond');
      await time.increase(WINDOW);
      await expect(hat.connect(challenger).challenge(1, { value: BOND })).to.be.revertedWith('the challenge time is over');
    });

    it('stops the count from becoming final by itself', async () => {
      const { hat } = await challenged(3n * ZEC);
      await time.increase(WINDOW);
      await expect(hat.finalize(1)).to.be.revertedWith('this count is not waiting');
    });

    it('costs a lying poster the bond, and the true count is used', async () => {
      const { hat, token, cause1, challenger, counters } = await challenged(3n * ZEC); // the truth is 1
      const sigs = await signCount(hat, counters.slice(0, 2), 1, 100, ZEC, 2, ethers.ZeroHash);
      await expect(hat.resolve(1, ZEC, 2, ethers.ZeroHash, sigs)).to.emit(hat, 'CountRejected').withArgs(1, challenger.address);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      expect(await hat.bondOwed(challenger.address)).to.equal(2n * BOND);
      expect((await hat.getPost(1)).status).to.equal(4); // Rejected
    });

    it('costs a wrong challenger the bond', async () => {
      const { hat, token, cause1, poster, challenger, counters } = await challenged(ZEC);
      const sigs = await signCount(hat, [counters[2], counters[0]], 1, 100, ZEC, 2, ethers.ZeroHash);
      await hat.resolve(1, ZEC, 2, ethers.ZeroHash, sigs);
      expect(await hat.bondOwed(poster.address)).to.equal(2n * BOND);
      expect(await hat.bondOwed(challenger.address)).to.equal(0);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      expect((await hat.getPost(1)).status).to.equal(3); // Final
    });

    it('needs two different counters, and nobody else', async () => {
      const { hat, counters, stranger } = await challenged(ZEC);
      const one = await signCount(hat, [counters[0]], 1, 100, ZEC, 2, ethers.ZeroHash);
      await expect(hat.resolve(1, ZEC, 2, ethers.ZeroHash, one)).to.be.revertedWith('not enough counters signed');
      await expect(hat.resolve(1, ZEC, 2, ethers.ZeroHash, [one[0], one[0]])).to.be.revertedWith('sort the signatures by signer, each counter once');
      const withStranger = await signCount(hat, [counters[0], stranger], 1, 100, ZEC, 2, ethers.ZeroHash);
      await expect(hat.resolve(1, ZEC, 2, ethers.ZeroHash, withStranger)).to.be.revertedWith('signed by someone who is not a counter');
      // Signatures for other numbers do not fit.
      const other = await signCount(hat, counters.slice(0, 2), 1, 100, 2n * ZEC, 2, ethers.ZeroHash);
      await expect(hat.resolve(1, ZEC, 2, ethers.ZeroHash, other)).to.be.reverted;
    });

    it('lets the counters throw out a count for a block that does not exist yet', async () => {
      const { hat, token, cause1, challenger, counters, poster } = await challenged(3n * ZEC);
      const sigs = await signReject(hat, counters.slice(1, 3), 1);
      await hat.resolveInvalid(1, sigs);
      expect(await token.balanceOf(cause1.address)).to.equal(0);
      expect(await hat.bondOwed(challenger.address)).to.equal(2n * BOND);
      expect((await hat.getCause(1)).lastHeight).to.equal(0);
      await hat.connect(poster).postCount(1, 50, 1, 0, ethers.ZeroHash, { value: BOND }); // the cause is free again
    });

    it('drops the count and returns both bonds when the counters stay silent', async () => {
      const { hat, token, cause1, poster, challenger } = await challenged(3n * ZEC);
      await expect(hat.voidStale(1)).to.be.revertedWith('the counters still have time');
      await time.increase(RESOLVE);
      await hat.voidStale(1);
      expect(await hat.bondOwed(poster.address)).to.equal(BOND);
      expect(await hat.bondOwed(challenger.address)).to.equal(BOND);
      expect(await token.balanceOf(cause1.address)).to.equal(0);
    });
  });

  describe('the end of the round', () => {
    it('gives sponsors back what no gift unlocked, each by their share', async () => {
      const { hat, token, sponsorA, sponsorB, cause1, poster, deadline } = await setup();
      await hat.connect(sponsorA).lockMatch(1, 3n * ZEC);
      await hat.connect(sponsorB).lockMatch(1, ZEC);
      await accept(hat, poster, 1, 100, ZEC); // 1 of 4 unlocked
      await expect(hat.connect(sponsorA).refund(1)).to.be.revertedWith('the round is not over for this cause');
      await time.increaseTo(deadline + 1);
      await expect(hat.connect(sponsorA).refund(1)).to.emit(hat, 'Refunded').withArgs(1, sponsorA.address, (3n * ZEC * 3n) / 4n);
      await hat.connect(sponsorB).refund(1);
      expect(await token.balanceOf(sponsorA.address)).to.equal(10n * ZEC - 3n * ZEC + (9n * ZEC) / 4n);
      expect(await token.balanceOf(sponsorB.address)).to.equal(10n * ZEC - ZEC + (3n * ZEC) / 4n);
      expect(await token.balanceOf(cause1.address)).to.equal(ZEC);
      expect(await token.balanceOf(hat.target)).to.equal(0);
      await expect(hat.connect(sponsorA).refund(1)).to.be.revertedWith('already taken back');
      await expect(hat.connect(poster).refund(1)).to.be.revertedWith('you locked nothing here');
    });

    it('takes no new count and no new match after the deadline', async () => {
      const { hat, sponsorA, poster, deadline } = await setup();
      await time.increaseTo(deadline + 1);
      await expect(hat.connect(poster).postCount(1, 100, 1, 0, ethers.ZeroHash, { value: BOND })).to.be.revertedWith('the round is over');
      await expect(hat.connect(sponsorA).lockMatch(1, ZEC)).to.be.revertedWith('the round is over');
    });

    it('waits with refunds while a count is still open, so the last gifts are paid first', async () => {
      const { hat, token, sponsorA, cause1, poster, deadline } = await setup();
      await hat.connect(sponsorA).lockMatch(1, 2n * ZEC);
      await time.increaseTo(deadline - 60);
      await hat.connect(poster).postCount(1, 100, 2n * ZEC, 4, ethers.ZeroHash, { value: BOND });
      await time.increaseTo(deadline + 1);
      await expect(hat.connect(sponsorA).refund(1)).to.be.revertedWith('the round is not over for this cause');
      await time.increase(WINDOW);
      await hat.finalize(1);
      await hat.connect(sponsorA).refund(1);
      expect(await token.balanceOf(cause1.address)).to.equal(2n * ZEC);
      expect(await token.balanceOf(sponsorA.address)).to.equal(8n * ZEC);
    });
  });

  describe('a cause moves its payout with its Zcash wallet', () => {
    const zKey = '0x' + '11'.repeat(31) + '42';

    it('accepts a text signed by the cause\'s Zcash key, once', async () => {
      const { hat, stranger, poster } = await setup({ zSigner: zcashAddressOf(zKey) });
      const text = await hat.payoutMessage(1, stranger.address);
      expect(text).to.equal(`Hatful: pay the match for cause 1 to ${stranger.address.toLowerCase()}. Round ${String(hat.target).toLowerCase()} on chain 31337. Change number 0.`);
      const sig = zcashSign(zKey, text);
      // Anyone can hand the signed text in. The cause needs no BNB.
      await expect(hat.connect(poster).setPayoutWithZcashSignature(1, stranger.address, sig)).to.emit(hat, 'PayoutChanged').withArgs(1, stranger.address, true);
      expect((await hat.getCause(1)).payout).to.equal(stranger.address);
      await expect(hat.setPayoutWithZcashSignature(1, stranger.address, sig)).to.be.revertedWith("not signed by the cause's Zcash wallet");
    });

    it('accepts the uncompressed form of the same signature', async () => {
      const { hat, stranger } = await setup({ zSigner: zcashAddressOf(zKey) });
      const sig = zcashSign(zKey, await hat.payoutMessage(1, stranger.address), { compressed: false });
      await hat.setPayoutWithZcashSignature(1, stranger.address, sig);
      expect((await hat.getCause(1)).payout).to.equal(stranger.address);
    });

    it('refuses another key, another address, another round and a damaged signature', async () => {
      const { hat, stranger, poster } = await setup({ zSigner: zcashAddressOf(zKey) });
      const text = await hat.payoutMessage(1, stranger.address);
      const otherKey = '0x' + '22'.repeat(32);
      await expect(hat.setPayoutWithZcashSignature(1, stranger.address, zcashSign(otherKey, text))).to.be.revertedWith("not signed by the cause's Zcash wallet");
      await expect(hat.setPayoutWithZcashSignature(1, poster.address, zcashSign(zKey, text))).to.be.revertedWith("not signed by the cause's Zcash wallet");
      const elsewhere = text.replace('chain 31337', 'chain 97');
      await expect(hat.setPayoutWithZcashSignature(1, stranger.address, zcashSign(zKey, elsewhere))).to.be.revertedWith("not signed by the cause's Zcash wallet");
      const sig = ethers.getBytes(zcashSign(zKey, text));
      const badHeader = Uint8Array.from(sig); badHeader[0] = 40;
      await expect(hat.setPayoutWithZcashSignature(1, stranger.address, badHeader)).to.be.reverted;
      await expect(hat.setPayoutWithZcashSignature(1, stranger.address, sig.slice(0, 64))).to.be.reverted;
      await expect(hat.setPayoutWithZcashSignature(2, stranger.address, sig)).to.be.revertedWith('this cause has no Zcash signing key');
    });

    it('also lets the current payout address move the payout', async () => {
      const { hat, cause1, stranger } = await setup();
      await expect(hat.connect(stranger).setPayout(1, stranger.address)).to.be.revertedWith('only the current payout address');
      await hat.connect(cause1).setPayout(1, stranger.address);
      expect((await hat.getCause(1)).payout).to.equal(stranger.address);
    });
  });

  describe('a giver checks that a gift was counted', () => {
    it('finds a gift that is in the count and refuses one that is not', async () => {
      const { giftLeaf, merkleRoot, merkleProof } = await import('../count/gifts.mjs');
      const { hat, poster } = await setup();
      const gifts = [
        { txid: 'a54bd707b8c838664fd42de4f032b022c0a0bd07ee9ceeded16051e09317caae', index: 1, zat: 2000000n },
        { txid: '6bc481d00c5d6d703aa67364e0640598a4d34a90641c7ead93be8973472b50b7', index: 0, zat: 500000n },
        { txid: '11'.repeat(32), index: 2, zat: 100000n },
      ];
      const leaves = gifts.map(giftLeaf);
      await accept(hat, poster, 1, 100, 2600000n, 3, merkleRoot(leaves));
      for (const g of gifts) {
        expect(await hat.giftCounted(1, '0x' + g.txid, g.index, g.zat, merkleProof(leaves, giftLeaf(g)))).to.equal(true);
      }
      const g = gifts[0];
      const proof = merkleProof(leaves, giftLeaf(g));
      expect(await hat.giftCounted(1, '0x' + g.txid, g.index, g.zat + 1n, proof)).to.equal(false);
      expect(await hat.giftCounted(1, '0x' + '99'.repeat(32), 0, 1n, proof)).to.equal(false);
      expect(await hat.giftCounted(2, '0x' + g.txid, g.index, g.zat, proof)).to.equal(false);
    });
  });
});
