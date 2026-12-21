// Where the server learns about Zcash.
//   realZcash  the look-only counter (it holds only public counting keys) and, if set, the house wallet.
//   fakeZcash  an invented chain in memory. FOR AUTOMATED TESTS ONLY. The page shows a red banner in this mode.
import { randomBytes } from 'node:crypto';
import { Zecd, readSecret } from '../count/zecd.mjs';
import { need } from './env.mjs';

export function realZcash(zcash) {
  const url = process.env.ZCASH_COUNTER_RPC || 'http://127.0.0.1:' + zcash.counterPort;
  const password = readSecret(need('ZCASH_COUNTER_PASSWORD'));
  const counter = Object.fromEntries(zcash.causes.map((c) => [c.wallet, new Zecd({ url, password, wallet: c.wallet })]));
  const house = process.env.ZCASH_HOUSE_RPC
    ? new Zecd({ url: process.env.ZCASH_HOUSE_RPC, password: readSecret(need('ZCASH_HOUSE_PASSWORD')) })
    : null;
  return {
    test: false,
    readTip: () => counter[zcash.causes[0].wallet].height(),
    readPayments: (wallet) => counter[wallet].payments(),
    house,
  };
}

export function fakeZcash(zcash, { blockSeconds = Number(process.env.HATFUL_TEST_BLOCK_SECONDS || 3) } = {}) {
  let tip = 1000;
  let balance = 1;
  const payments = Object.fromEntries(zcash.causes.map((c) => [c.wallet, []]));
  const walletOf = Object.fromEntries(zcash.causes.map((c) => [c.address, c.wallet]));
  const timer = setInterval(() => {
    tip += 1;
    for (const list of Object.values(payments)) {
      for (const e of list) if (!(e.blockheight > 0)) Object.assign(e, { blockheight: tip, blocktime: Math.floor(Date.now() / 1000) });
    }
  }, blockSeconds * 1000);
  timer.unref();
  return {
    test: true,
    readTip: async () => tip,
    readPayments: async (wallet) => payments[wallet].map((e) => ({ ...e })),
    house: {
      balance: async () => balance,
      sendHidden: async (to, amount) => {
        const txid = randomBytes(32).toString('hex');
        payments[walletOf[to]].push({ category: 'receive', txid, vout: 0, amount: Number(amount), memoStr: '' });
        balance = Math.round((balance - Number(amount) - 0.0001) * 1e8) / 1e8;
        return txid;
      },
    },
  };
}
