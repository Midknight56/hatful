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
    this.token = new ethers.Contract(chain.token, abis.token, provider);
    this.passes = chain.pass ? new ethers.Contract(chain.pass, abis.pass, provider) : null;
    this.causes = chain.causes.map((c) => ({ ...c, ...zcashFile.causes.find((z) => z.wallet === c.wallet) }));
    this.network = zcashFile.network;
    this.birthday = zcashFile.birthday;
    this.keeper = new Keeper({ hat: this.hat, poster: who.poster, counters: who.counters, causes: this.causes, zcash, log });
    this.house = { start: null, balance: null };
    this.problem = null;
    this.busy = null;
    this.passesDone = 0;
    const kept = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : null;
    this.past = kept?.hatful === chain.hatful ? kept : { hatful: chain.hatful, next: chain.fromBlock, seen: '', events: [] };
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
      if (this.zcash.house && this.passesDone % 4 === 0) {
        this.house.balance = Number(await this.zcash.house.balance());
        this.house.start ??= this.house.balance;
      }
      this.passesDone += 1;
      this.problem = null;
    } catch (e) {
      this.problem = e.shortMessage || e.message;
      this.log('pass failed:', this.problem);
    }
  }

  /** What happened on BNB Chain, newest first. It asks only when the round has changed. */
  async readEvents() {
    const { causes, postTotal } = this.keeper.state;
    const now = JSON.stringify([postTotal, causes.map((c) => c.chain)]);
    if (now === this.past.seen && this.passesDone % 40 !== 0) return;
    const tip = await this.provider.getBlockNumber();
    while (this.past.next <= tip) {
      const to = Math.min(tip, this.past.next + 900);
      const logs = await this.provider.getLogs({ address: [this.chain.hatful, ...(this.chain.pass ? [this.chain.pass] : [])], fromBlock: this.past.next, toBlock: to });
      for (const l of logs) {
        const e = this.hat.interface.parseLog(l) ?? this.passes?.interface.parseLog(l);
        if (e) this.past.events.unshift({ name: e.name, args: plain(e.args.toObject()), tx: l.transactionHash, block: l.blockNumber });
      }
      this.past.next = to + 1;
    }
    this.past.seen = now;
    this.past.events.length = Math.min(this.past.events.length, 60);
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    fs.writeFileSync(this.dataFile, JSON.stringify(this.past));
  }

  /** Everything the page needs. Nothing in it is a secret. */
  view() {
    const { cfg, chain, keeper: { state }, house } = this;
    return {
      testMode: this.zcash.test, network: this.network, hatful: chain.hatful, token: chain.token, pass: chain.pass ?? null,
      // What a visitor's own BNB Chain wallet needs to know about this chain.
      chain: { chainId: cfg.chainId, name: cfg.label, rpc: process.env.HATFUL_PUBLIC_RPC || cfg.rpc, coin: cfg.coin, explorer: cfg.explorer, practice: true },
      mixnet: this.mixnet ? { on: true, tunnelReadyMs: this.mixnet.setupMs } : { on: false },
      zcash: { tip: state.tip, from: this.birthday, lightServer: this.zcash.lightServer },
      rules: state.rules, chainTime: state.chainTime, updatedAt: state.updatedAt,
      causes: state.causes.map((c) => ({ ...c, address: this.causes.find((x) => x.id === c.id).address, key: this.causes.find((x) => x.id === c.id).key })),
      events: this.past.events.slice(0, 24),
      house: { giftSizes: GIFT_SIZES, matchSizes: MATCH_SIZES, canGive: this.canGive(), balance: house.balance },
      problem: this.problem,
    };
  }

  // The house keeps half of its practice coins for later visitors.
  canGive() { return this.house.balance !== null && this.house.balance > this.house.start / 2; }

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
      if (!this.zcash.house) throw no(503, 'this server has no house wallet');
      if (!GIFT_SIZES.includes(size)) throw no(400, 'pick one of the gift sizes');
      if (!NOTE.test(note)) throw no(400, 'that note is not in the right form');
      if (!this.canGive()) throw no(429, 'the house keeps the rest of its practice coins for later visitors');
      const txid = await this.zcash.house.sendHidden(c.address, size, note);
      this.zcash.remember(c.id, txid, size);
      this.log(`house gift ${size} to cause ${c.id}: ${txid}`);
      return { txid };
    },

    match: async ({ cause, amount }) => {
      const c = this.cause(cause);
      if (!MATCH_SIZES.includes(amount)) throw no(400, 'pick one of the match sizes');
      const units = toZat(amount) * BigInt(this.keeper.state.rules.unitsPerZat);
      const { sponsor } = this.who;
      const receipt = await this.send(sponsor, async () => {
        const token = this.token.connect(sponsor);
        if ((await token.balanceOf(sponsor.address)) < units) await (await token.mint(sponsor.address, units)).wait();
        if ((await token.allowance(sponsor.address, this.chain.hatful)) < units) await (await token.approve(this.chain.hatful, ethers.MaxUint256)).wait();
        return this.hat.connect(sponsor).lockMatch(c.id, units);
      });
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
