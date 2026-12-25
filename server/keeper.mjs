// The keeper does the jobs that anyone may do in a round:
//   - count each cause's gifts with its public counting key,
//   - post a new count on BNB Chain when gifts came in,
//   - challenge a count that does not match its own,
//   - sign as the counters when a challenge must be settled (in a practice round we hold their keys),
//   - make a count final when the challenge time is over.
// It holds no key that can spend a gift.
import { sameTally, tallyOf } from '../count/gifts.mjs';

const COUNT_TYPES = { Count: [
  { name: 'causeId', type: 'uint32' }, { name: 'height', type: 'uint64' }, { name: 'heldZat', type: 'uint64' },
  { name: 'gifts', type: 'uint32' }, { name: 'root', type: 'bytes32' }, { name: 'passRoot', type: 'bytes32' },
] };
const REJECT_TYPES = { Reject: [{ name: 'postId', type: 'uint64' }] };
const STATUS = ['none', 'waiting', 'challenged', 'final', 'rejected', 'void'];

export class Keeper {
  /**
   * @param hat      the Hatful contract, connected to a provider
   * @param poster   signer that posts, challenges and finalizes (it pays the bond and the fees)
   * @param counters signers of the named counters (two are enough)
   * @param causes   [{ id, name }]
   * @param zcash    where the counts come from (see server/zcash-source.mjs)
   */
  constructor({ hat, poster, counters, causes, zcash, clock = () => Math.floor(Date.now() / 1000), log = () => {} }) {
    Object.assign(this, { hat, poster, counters, causes, zcash, clock, log });
    this.write = hat.connect(poster);
    this.state = { tip: 0, rules: null, causes: [], updatedAt: 0 };
    this.bondsFree = true; // look once at the start, and after each count that gives a bond back
  }

  async sign(types, value) {
    this.domain ??= {
      name: 'Hatful', version: '2', chainId: (await this.hat.runner.provider.getNetwork()).chainId, verifyingContract: await this.hat.getAddress(),
    };
    const pairs = [];
    for (const c of this.counters.slice(0, 2)) pairs.push({ address: c.address, sig: await c.signTypedData(this.domain, types, value) });
    return pairs.sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)).map((p) => p.sig);
  }

  /** One pass over every cause. Returns what it did, in plain words. */
  async tick() {
    const tip = await this.zcash.refresh();
    let board = await this.hat.board();
    const now = this.clock();
    const did = [];
    for (const cause of this.causes) {
      const job = await this.nextJob(cause.id, board, tip, now);
      if (!job) continue;
      try {
        const receipt = await (await job.send()).wait();
        this.bondsFree ||= Boolean(job.frees);
        did.push({ cause: cause.id, what: job.what, tx: receipt.hash });
        this.log(`cause ${cause.id}: ${job.what} (${receipt.hash})`);
      } catch (e) {
        // A send that failed has still moved the signer's own count of its transactions. Read it again from the chain.
        this.poster.reset?.();
        this.log(`cause ${cause.id}: could not ${job.what}: ${e.shortMessage || e.message}`);
      }
    }
    if (this.bondsFree) await this.takeBonds(board.bond, did);
    if (did.length) board = await this.hat.board();
    this.state = this.view(board, tip, now);
    return did;
  }

  /** A final count gives its bond back. It waits in the contract, so the keeper fetches it, three or more at once: one fee for many. */
  async takeBonds(bond, did) {
    try {
      const owed = await this.hat.bondOwed(await this.poster.getAddress());
      if (owed >= 3n * bond) {
        const receipt = await (await this.write.withdrawBond()).wait();
        did.push({ cause: 0, what: 'take the bonds back', tx: receipt.hash });
        this.log(`take the bonds back (${receipt.hash})`);
      }
      this.bondsFree = false;
    } catch (e) {
      this.poster.reset?.();
      this.log(`could not take the bonds back: ${e.shortMessage || e.message}`);
    }
  }

  /** The one thing to do now for a cause, or null. */
  async nextJob(causeId, board, tip, now) {
    const on = board.causes[causeId - 1];
    const post = board.open[causeId - 1];
    const id = on.waitingPost;
    const status = STATUS[Number(post.status)];
    if (id === 0n) {
      const mine = tallyOf(this.zcash.count(causeId, Math.min(tip, Number(board.closeHeight))));
      const news = mine.root !== on.giftsRoot || mine.heldZat > on.peakHeld;
      if (!news || mine.height <= Number(on.lastHeight) || now > Number(board.postDeadline)) return null;
      return {
        what: `post a count: ${mine.gifts} gifts, ${mine.heldZat} zatoshi held at block ${mine.height}`,
        send: () => this.write.postCount(causeId, mine, { value: board.bond }),
      };
    }
    const height = Number(post.tally.height);
    const truth = height > tip ? null : tallyOf(this.zcash.count(causeId, height)); // null: that block does not exist yet
    const right = truth !== null && sameTally(truth, post.tally);
    const open = now < Number(post.postedAt + board.challengeWindow);
    if (status === 'waiting' && open && !right) {
      return { what: 'challenge a count that does not match', send: () => this.write.challenge(id, { value: board.bond }) };
    }
    if (status === 'waiting' && !open && right) return { what: 'make the count final', frees: true, send: () => this.write.finalize(id) };
    if (status === 'challenged' && !truth) {
      const sigs = await this.sign(REJECT_TYPES, { postId: id });
      return { what: 'throw out a count for a block that does not exist', frees: true, send: () => this.write.resolveInvalid(id, sigs) };
    }
    if (status === 'challenged') {
      const sigs = await this.sign(COUNT_TYPES, { causeId, ...truth });
      return { what: "settle the challenge with the counters' count", frees: true, send: () => this.write.resolve(id, truth, sigs) };
    }
    return null;
  }

  /** The round as the page shows it: what the counter sees on Zcash, and what BNB Chain has accepted. */
  view(board, tip, now) {
    const causes = this.causes.map((cause) => {
      const on = board.causes[cause.id - 1];
      const post = board.open[cause.id - 1];
      const mine = this.zcash.count(cause.id, Math.min(tip, Number(board.closeHeight)));
      return {
        id: cause.id, name: cause.name,
        seen: {
          height: mine.height, gifts: mine.gifts, heldZat: String(mine.heldZat), root: mine.root, passRoot: mine.passRoot,
          waiting: this.zcash.waiting(cause.id).map(({ txid, amount }) => ({ txid, amount })),
          list: mine.list.map((g) => ({ txid: g.txid, index: g.index, zat: String(g.zat), height: g.height, time: g.time, note: g.note })),
        },
        chain: {
          payout: on.payout, zSigner: on.zSigner, keyHash: on.keyHash, locked: String(on.locked), paid: String(on.paid), peakHeld: String(on.peakHeld),
          lastHeight: Number(on.lastHeight), gifts: Number(on.gifts), giftsRoot: on.giftsRoot, passRoot: on.passRoot,
          post: on.waitingPost === 0n ? null : {
            id: String(on.waitingPost), status: STATUS[Number(post.status)], height: Number(post.tally.height),
            heldZat: String(post.tally.heldZat), gifts: Number(post.tally.gifts), finalAfter: Number(post.postedAt + board.challengeWindow),
          },
        },
      };
    });
    const rules = {
      challengeSeconds: Number(board.challengeWindow), openHeight: Number(board.openHeight), closeHeight: Number(board.closeHeight), postDeadline: Number(board.postDeadline),
      bond: String(board.bond), unitsPerZat: String(board.unitsPerZat),
    };
    return { tip, rules, causes, chainTime: Number(board.time), postTotal: Number(board.postTotal), updatedAt: now };
  }
}
