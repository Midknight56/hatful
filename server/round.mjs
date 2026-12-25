// One running round: the keeper, what happened on BNB Chain, and the jobs a visitor may ask for.
// server/server.mjs offers it on this computer. server/relay.mjs offers it on the public page.
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { Keeper } from './keeper.mjs';
import { toZat } from '../count/gifts.mjs';

export const GIFT_SIZES = ['0.0005', '0.001', '0.002']; // ZEC. Fixed sizes, so an odd amount cannot point at one giver.
export const MATCH_SIZES = ['0.005', '0.01', '0.02'];
const NOTE = /^hatful gift( [0-9a-f]{64})?$/;
const COUNT_GAS = 350000n; // to post one count and to make it final (measured: 334,054)

/** An error that the visitor may read. */
export const no = (status, text) => Object.assign(new Error(text), { status });

export class Round {
  /**
   * @param chain    what deployments/<network>.json holds
   * @param cfg      the network's settings from server/config.mjs
   * @param who      the signers of each job
   * @param zcash    where the counts come from (server/zcash-source.mjs)
   * @param mixnet   the running mixnet tunnel, or null
   * @param dataFile where the list of what happened is kept between two starts
   */
  constructor({ chain, zcashFile, cfg, abis, provider, who, zcash, mixnet, dataFile, log }) {
    Object.assign(this, { chain, cfg, provider, who, zcash, mixnet, dataFile, log });
    this.hat = new ethers.Contract(chain.hatful, abis.hatful, provider);
    this.passes = chain.pass ? new ethers.Contract(chain.pass, abis.pass, provider) : null;
    this.causes = chain.causes.map((c) => ({ ...c, ...zcashFile.causes.find((z) => z.wallet === c.wallet) }));
    this.network = zcashFile.network;
    this.keeper = new Keeper({ hat: this.hat, poster: who.poster, counters: who.counters, causes: this.causes, zcash, log });
    this.countsLeft = Infinity; // how many counts the keeper's coins still pay for
    this.house = null; // the coins of the house wallet: { ready, all }. null: no wallet here, or it is down
    this.problem = null;
    this.busy = null;
    this.passesDone = 0;
    this.goodAt = Date.now(); // the last pass without a problem
    this.look = 0;
    // What is kept belongs to one round. A test chain that starts again uses the same addresses again.
    const id = `${chain.hatful} ${chain.deployedAt}`;
    const kept = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : null;
    this.past = kept?.id === id ? kept : { id, next: chain.fromBlock, seen: '', events: [], house: null };
  }

  /** One pass. A second call while one runs waits for that one. */
  pass() {
    this.busy ??= this.onePass().finally(() => { this.busy = null; });
    return this.busy;
  }

  async onePass() {
    try {
      const around = this.mixnet?.bypasses() ?? [];
      if (around.length) this.leaked = [...new Set(around.map((c) => c.host))].join(', ');
      if (this.leaked) throw new Error(`a call went around the mixnet (to ${this.leaked}). The keeper has stopped.`);
      await this.keeper.tick();
      await this.readEvents();
      if (this.passesDone % 4 === 0 || this.houseGives() === 'soon') await this.lookAtHouse();
      if (this.passesDone % 4 === 0) await this.lookAtCoins();
      this.passesDone += 1;
      this.goodAt = Date.now();
      this.problem = null;
    } catch (e) {
      this.problem = e.shortMessage || e.message;
      this.log('pass failed:', this.problem);
    }
  }

  /** The keeper pays BNB Chain's fees and a bond for each count. On a test chain its coins never end. */
  async lookAtCoins() {
    if (!this.cfg.feeGwei) return;
    const oneCount = COUNT_GAS * ethers.parseUnits(this.cfg.feeGwei, 'gwei') + BigInt(this.keeper.state.rules.bond);
    this.countsLeft = Number(await this.provider.getBalance(this.who.poster.address) / oneCount);
  }

  /** The house wallet only helps visitors. When it is down, the counting goes on. */
  async lookAtHouse() {
    if (!this.zcash.house) return;
    this.house = await this.zcash.house.money().catch((e) => { this.log('the house wallet does not answer:', e.message); return null; });
    if (!this.house) return;
    const day = new Date().toISOString().slice(0, 10);
    const { past } = this;
    if (past.house?.day === day && past.house.start >= this.house.all) return;
    past.house = { day, start: this.house.all }; // the most it had today
    this.keep();
  }

  /**
   * What happened on BNB Chain, newest first. It asks when the round has changed or a job was done,
   * and then it looks three times and a few blocks back, because not every public node of BNB Chain
   * knows the newest block at once. It also asks every fourth pass: a sponsor who takes back a match,
   * and a pass that a giver claims by themselves, change nothing in what the keeper compares.
   */
  async readEvents() {
    const { causes, postTotal } = this.keeper.state;
    const now = JSON.stringify([postTotal, causes.map((c) => c.chain)]);
    if (now !== this.past.seen) this.look = 3;
    if (!this.look && this.passesDone % 4 !== 0) return;
    this.look = Math.max(0, this.look - 1);
    const tip = Number(await this.provider.send('eth_blockNumber', [])); // `getBlockNumber` may give an older answer
    const known = new Set(this.past.events.map((e) => e.tx + e.index));
    const address = [this.chain.hatful, this.chain.pass].filter(Boolean);
    for (let from = Math.max(this.chain.fromBlock, this.past.next - 30); from <= tip; from = this.past.next) {
      const to = Math.min(tip, from + 900);
      for (const l of await this.provider.getLogs({ address, fromBlock: from, toBlock: to })) {
        const e = this.hat.interface.parseLog(l) ?? this.passes?.interface.parseLog(l);
        if (!e || known.has(l.transactionHash + l.index)) continue;
        this.past.events.push({ name: e.name, args: plain(e.args.toObject()), tx: l.transactionHash, block: l.blockNumber, index: l.index });
      }
      this.past.next = to + 1;
    }
    this.past.events.sort((a, b) => b.block - a.block || b.index - a.index);
    this.past.events.length = Math.min(this.past.events.length, 60);
    this.past.seen = now;
    this.keep();
  }

  keep() {
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    fs.writeFileSync(this.dataFile, JSON.stringify(this.past));
  }

  /** Everything the page needs. Nothing in it is a secret. */
  view() {
    const { cfg, chain, keeper: { state } } = this;
    return {
      testMode: this.zcash.test, network: this.network, hatful: chain.hatful, token: chain.token, pass: chain.pass ?? null,
      agent: chain.agent ? { id: chain.agent.id, list: chain.agent.list } : null, // see server/agent.mjs
      // What a visitor's own BNB Chain wallet needs to know about this chain.
      chain: { chainId: cfg.chainId, name: cfg.label, rpc: process.env.HATFUL_PUBLIC_RPC || cfg.rpc, coin: cfg.coin, explorer: cfg.explorer, practice: true },
      mixnet: this.mixnet ? { on: true, tunnelReadyMs: this.mixnet.setupMs } : { on: false },
      zcash: { tip: state.tip, from: this.zcash.from, lightServer: this.zcash.lightServer },
      rules: state.rules, chainTime: state.chainTime, updatedAt: state.updatedAt,
      causes: state.causes.map((c) => ({ ...c, address: this.causes.find((x) => x.id === c.id).address, key: this.causes.find((x) => x.id === c.id).key })),
      events: this.past.events.slice(0, 24),
      house: { giftSizes: GIFT_SIZES, matchSizes: MATCH_SIZES, gives: this.houseGives() },
      problem: this.problem ?? (this.countsLeft < 1 ? 'it waits for practice coins to pay the fees of BNB Chain. Every gift is safe on Zcash and is counted then.' : null),
    };
  }

  /** 'now', 'soon' (its change waits for the next blocks), 'tomorrow', or 'never' (no wallet here). */
  houseGives() {
    if (!this.house) return 'never';
    if (this.house.all <= 0.8 * this.past.house.start) return 'tomorrow'; // at most a fifth a day, so it never runs dry
    return this.house.ready > Number(GIFT_SIZES.at(-1)) + 0.0005 ? 'now' : 'soon'; // the biggest gift and its fee
  }

  cause(id) {
    const c = this.causes.find((x) => x.id === Number(id));
    if (!c) throw no(404, 'no such cause');
    return c;
  }

  /** Sends a transaction. When it fails, the signer's own numbering is read again from the chain. */
  async send(signer, make) {
    try {
      return await (await make()).wait();
    } catch (e) {
      signer.reset();
      throw no(400, 'BNB Chain refused it: ' + (e.reason || e.revert?.args?.[0] || e.shortMessage || e.message));
    }
  }

  /** The jobs of the house. Each one checks what it gets, because a stranger may have sent it. */
  jobs = {
    gift: async ({ cause, size, note = 'hatful gift' }) => {
      const c = this.cause(cause);
      if (!GIFT_SIZES.includes(size)) throw no(400, 'pick one of the gift sizes');
      if (!NOTE.test(note)) throw no(400, 'that note is not in the right form');
      await this.lookAtHouse();
      const gives = this.houseGives();
      if (gives === 'never') throw no(503, 'no house wallet answers here');
      if (gives === 'tomorrow') throw no(429, 'the house wallet gave enough for today. It gives again tomorrow.');
      if (gives === 'soon') throw no(429, 'the house wallet waits for its change. Try again in two minutes.');
      const txid = await this.zcash.house.sendHidden(c.address, size, note);
      this.zcash.remember(c.id, txid, size);
      this.log(`house gift ${size} to cause ${c.id}: ${txid}`);
      return { txid };
    },

    match: async ({ cause, amount }) => {
      const c = this.cause(cause);
      if (!MATCH_SIZES.includes(amount)) throw no(400, 'pick one of the match sizes');
      const units = toZat(amount) * BigInt(this.keeper.state.rules.unitsPerZat);
      const { sponsor } = this.who; // scripts/deploy.mjs gave it tokens, and it allows this round to take them
      const receipt = await this.send(sponsor, () => this.hat.connect(sponsor).lockMatch(c.id, units));
      this.log(`house match ${amount} for cause ${c.id}: ${receipt.hash}`);
      return { tx: receipt.hash };
    },

    // A cause moves its payout with a text signed in its Zcash wallet. The contract checks the
    // signature by itself. The house only carries it to the chain and pays the fee.
    payout: async ({ cause, to, signature }) => {
      const c = this.cause(cause);
      if (!ethers.isAddress(to)) throw no(400, 'that is not a BNB Chain address');
      const sig = '0x' + String(signature || '').replace(/^0x/, '');
      if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw no(400, 'that is not a wallet signature');
      const { poster } = this.who;
      const receipt = await this.send(poster, () => this.hat.connect(poster).setPayoutWithZcashSignature(c.id, to, sig));
      this.log(`cause ${c.id} moved its payout with a Zcash wallet signature: ${receipt.hash}`);
      return { tx: receipt.hash, payout: ethers.getAddress(to) };
    },

    // A giver's pass. The contract checks the proof. The house pays the fee, so the giver's own
    // address needs no coins, and nobody can follow coins from the giver to it.
    pass: async ({ causeId, holder, depth, root, mark, points }) => {
      if (!this.passes) throw no(503, 'this round has no passes');
      if (this.countsLeft < 3) throw no(503, 'the keeper saves its last coins for the counts. Try again later.');
      const c = this.cause(causeId);
      if (!ethers.isAddress(holder)) throw no(400, 'that is not a BNB Chain address');
      const number = (n) => { if (!/^\d{1,78}$/.test(String(n))) throw no(400, 'that is not a proof'); return BigInt(n); };
      if (!Array.isArray(points) || points.length !== 8) throw no(400, 'that is not a proof');
      const { poster } = this.who;
      const receipt = await this.send(poster, () => this.passes.connect(poster).claim(c.id, holder, number(depth), number(root), number(mark), points.map(number)));
      this.log(`a giver's pass for cause ${c.id}: ${receipt.hash}`);
      return { tx: receipt.hash, holder: ethers.getAddress(holder) };
    },
  };

  /** Runs one job. It runs beside the passes, but never two at once, so no two sends mix up their numbers. */
  async run(kind, args) {
    if (!Object.hasOwn(this.jobs, kind)) throw no(404, 'no such job');
    const before = this.queue ?? Promise.resolve();
    const job = before.catch(() => {}).then(async () => {
      await this.busy;
      return this.jobs[kind](args ?? {});
    });
    this.queue = job.catch(() => {});
    const answer = await job;
    this.look = 3;
    this.pass();
    return answer;
  }
}

/** Turns the parts of an event into plain text and numbers. */
function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (typeof v?.toObject === 'function') return plain(v.toObject());
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
