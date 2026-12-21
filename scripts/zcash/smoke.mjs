// Checks the Zcash side: the counter can read every cause, and (with "send") the house can pay a hidden practice gift.
import fs from 'node:fs';
import { Zecd, readSecret } from '../../count/zecd.mjs';
import { countAt, fromZat } from '../../count/gifts.mjs';

const round = JSON.parse(fs.readFileSync(new URL('../../deployments/zcash-practice.json', import.meta.url), 'utf8'));
const counterPw = readSecret(process.env.ZCASH_COUNTER_PASSWORD || 'wsl:Ubuntu-24.04:/home/qnx/bnb-practice/zecd/counter/rpc.password');
const housePw = readSecret(process.env.ZCASH_HOUSE_PASSWORD || 'wsl:Ubuntu-24.04:/home/qnx/bnb-practice/zecd/data/rpc.password');
const counterUrl = process.env.ZCASH_COUNTER_RPC || 'http://127.0.0.1:' + round.counterPort;
const house = new Zecd({ url: process.env.ZCASH_HOUSE_RPC || 'http://127.0.0.1:18899', password: housePw });

const tip = await new Zecd({ url: counterUrl, password: counterPw, wallet: round.causes[0].wallet }).height();
console.log('counter sees Zcash block', tip, '| house balance', await house.balance());
if (process.argv[2] === 'send') {
  const to = round.causes[Number(process.argv[3] || 0)];
  const t0 = Date.now();
  const txid = await house.sendHidden(to.address, process.argv[4] || '0.0005', 'hatful practice gift');
  console.log('sent to', to.wallet, 'txid', txid, 'in', Date.now() - t0, 'ms');
}
for (const c of round.causes) {
  const z = new Zecd({ url: counterUrl, password: counterPw, wallet: c.wallet });
  const list = await z.payments();
  const n = countAt(list, tip);
  console.log(c.wallet, '| payments listed', list.length, '| gifts', n.gifts, '| held', fromZat(n.heldZat), 'ZEC | waiting (not in a block yet)', list.filter((e) => !(e.blockheight > 0)).length);
}
