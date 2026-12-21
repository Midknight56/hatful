// The keeper does the jobs that anyone may do in a round:
//   - count each cause's gifts with its public counting key,
//   - post a new count on BNB Chain when gifts came in,
//   - challenge a count that does not match its own,
//   - sign as the counters when a challenge must be settled (in a practice round we hold their keys),
//   - make a count final when the challenge time is over.
// It holds no key that can spend a gift.
import { countAt } from '../count/gifts.mjs';

const COUNT_TYPES = { Count: [
  { name: 'causeId', type: 'uint32' }, { name: 'height', type: 'uint64' }, { name: 'heldZat', type: 'uint64' },
  { name: 'gifts', type: 'uint32' }, { name: 'root', type: 'bytes32' },
] };
const REJECT_TYPES = { Reject: [{ name: 'postId', type: 'uint64' }] };
const STATUS = ['none', 'waiting', 'challenged', 'final', 'rejected', 'void'];

export class Keeper {
  /**
   * @param hat          the Hatful contract, connected to a provider
   * @param poster       signer that posts, challenges and finalizes (it pays the bond and the fees)
   * @param counters     signers of the named counters (two are enough)
   * @param causes       [{ id, wallet, name }]
   * @param readPayments async (wallet) => the cause account's payments, as the wallet server lists them
   * @param readTip      async () => newest Zcash block the counter has seen
   * @param minDepth     how deep a block must be before its gifts are counted (1 = the newest block)
   */
  constructor({ hat, poster, counters, causes, readPayments, readTip, minDepth = 1, clock = () => Math.floor(Date.now() / 1000), log = () => {} }) {
    Object.assign(this, { hat, poster, counters, causes, readPayments, readTip, minDepth, clock, log });
    this.write = hat.connect(poster);
    this.state = { tip: 0, causes: [], updatedAt: 0 };
    this.fixed = null;
  }

  async rules() {
    if (!this.fixed) {
      const [bond, window, closeHeight, postDeadline, chain] = await Promise.all([
        this.hat.bond(), this.hat.challengeWindow(), this.hat.closeHeight(), this.hat.postDeadline(), this.hat.runner.provider.getNetwork(),
      ]);
      this.fixed = {
        bond, window: Number(window), closeHeight: Number(closeHeight), postDeadline: Number(postDeadline),
        domain: { name: 'Hatful', version: '1', chainId: chain.chainId, verifyingContract: await this.hat.getAddress() },
      };
    }
    return this.fixed;
  }

  async sign(types, value) {
    const { domain } = await this.rules();
    const pairs = [];
    for (const c of this.counters.slice(0, 2)) pairs.push({ address: c.address, sig: await c.signTypedData(domain, types, value) });
    return pairs.sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)).map((p) => p.sig);
  }

  /** One pass over every cause. Returns what it did, in plain words. */
  async tick() {
    const rules = await this.rules();
    const tip = Number(await this.readTip());
    const now = this.clock();
    const did = [];
    const view = [];
    for (const cause of this.causes) {
      const payments = await this.readPayments(cause.wallet);
      const safe = Math.min(tip - (this.minDepth - 1), rules.closeHeight);
      const mine = countAt(payments, safe);
      let on = await this.hat.getCause(cause.id);
      const act = async (what, send) => {
        try {
          const tx = await send();
          const receipt = await tx.wait();
          did.push({ cause: cause.id, what, tx: receipt.hash });
          this.log(`cause ${cause.id}: ${what} (${receipt.hash})`);
          on = await this.hat.getCause(cause.id);
        } catch (e) {
          // A send that failed has still moved the signer's own count of its transactions. Read it again from the chain.
          this.poster.reset?.();
          this.log(`cause ${cause.id}: could not ${what}: ${e.shortMessage || e.message}`);
        }
      };

      if (on.waitingPost !== 0n) {
        const id = on.waitingPost;
        const p = await this.hat.getPost(id);
        const height = Number(p.height);
        const future = height > tip;
        const truth = future ? null : countAt(payments, height);
        const wrong = future || truth.heldZat !== p.heldZat || truth.gifts !== Number(p.gifts) || truth.root !== p.root;
        const status = STATUS[Number(p.status)];
        if (status === 'waiting' && wrong && now < Number(p.postedAt) + rules.window) {
          await act('challenge a count that does not match', () => this.write.challenge(id, { value: rules.bond }));
        } else if (status === 'waiting' && !wrong && now >= Number(p.postedAt) + rules.window) {
          await act('make the count final', () => this.write.finalize(id));
        } else if (status === 'challenged' && future) {
          const sigs = await this.sign(REJECT_TYPES, { postId: id });
          await act('throw out a count for a block that does not exist', () => this.write.resolveInvalid(id, sigs));
        } else if (status === 'challenged') {
          const sigs = await this.sign(COUNT_TYPES, { causeId: cause.id, height, heldZat: truth.heldZat, gifts: truth.gifts, root: truth.root });
          await act('settle the challenge with the counters\' count', () => this.write.resolve(id, truth.heldZat, truth.gifts, truth.root, sigs));
        }
      } else if (
        mine.height > Number(on.lastHeight) && now <= rules.postDeadline &&
        (mine.root !== on.giftsRoot || mine.heldZat > on.peakHeld)
      ) {
        await act(`post a count: ${mine.gifts} gifts, ${mine.heldZat} zatoshi held at block ${mine.height}`,
          () => this.write.postCount(cause.id, mine.height, mine.heldZat, mine.gifts, mine.root, { value: rules.bond }));
      }

      const waitingPost = on.waitingPost === 0n ? null : await this.hat.getPost(on.waitingPost);
      view.push({
        id: cause.id, name: cause.name, wallet: cause.wallet,
        // What the counter sees on Zcash right now.
        seen: {
          height: mine.height, gifts: mine.gifts, heldZat: mine.heldZat.toString(), root: mine.root,
          notInBlock: payments.filter((e) => e.category === 'receive' && !(e.blockheight > 0)).map((e) => ({ txid: e.txid, index: e.vout ?? 0, amount: e.amount })),
          list: mine.list.map((g) => ({ txid: g.txid, index: g.index, zat: g.zat.toString(), height: g.height, time: g.time, onBnb: g.height <= Number(on.lastHeight) })),
        },
        // What BNB Chain has accepted.
        chain: {
          payout: on.payout, zSigner: on.zSigner, keyHash: on.keyHash, locked: on.locked.toString(), paid: on.paid.toString(), peakHeld: on.peakHeld.toString(),
          lastHeight: Number(on.lastHeight), gifts: Number(on.gifts), giftsRoot: on.giftsRoot,
          waiting: waitingPost && {
            id: on.waitingPost.toString(), status: STATUS[Number(waitingPost.status)], height: Number(waitingPost.height),
            heldZat: waitingPost.heldZat.toString(), gifts: Number(waitingPost.gifts),
            finalAfter: Number(waitingPost.postedAt) + rules.window,
          },
        },
        leaves: mine.leaves,
      });
    }
    this.state = { tip, causes: view, updatedAt: now };
    return did;
  }
}
