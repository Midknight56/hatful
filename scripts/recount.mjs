// Count it yourself. This reads each cause's gifts from YOUR OWN look only wallet server (made from
// the public counting keys in deployments/zcash-practice.json) and compares the result with what
// the contract on BNB Chain has accepted. It sends nothing and it cannot spend anything.
// Usage: node scripts/recount.mjs [local|bscTestnet]
import fs from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv, need } from '../server/env.mjs';
import { loadRound, networkOf } from '../server/config.mjs';
import { Zecd, readSecret } from '../count/zecd.mjs';
import { countAt, fromZat } from '../count/gifts.mjs';

loadEnv();
const net = process.argv[2] || 'local';
const cfg = networkOf(net);
const { chain, zcash, hatfulAbi } = loadRound(net);
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
const hat = new ethers.Contract(chain.hatful, hatfulAbi, provider);
const url = process.env.ZCASH_COUNTER_RPC || 'http://127.0.0.1:' + zcash.counterPort;
const password = readSecret(need('ZCASH_COUNTER_PASSWORD'));

let different = 0;
console.log(`Round ${chain.hatful} on ${net}. Counting with the public keys only.\n`);
for (const c of chain.causes) {
  const key = zcash.causes.find((z) => z.wallet === c.wallet).key;
  const on = await hat.getCause(c.id);
  // The key on the chain is a fingerprint. It must be the fingerprint of the key we count with.
  const keyOk = ethers.sha256(ethers.toUtf8Bytes(key)) === on.keyHash;
  const wallet = new Zecd({ url, password, wallet: c.wallet });
  const payments = await wallet.payments();
  const tip = await wallet.height();
  const now = countAt(payments, tip);
  const lines = [`${c.name}`, `  counting key matches the fingerprint on BNB Chain: ${keyOk ? 'yes' : 'NO'}`];
  if (!keyOk) different++;
  if (Number(on.lastHeight) === 0) {
    lines.push('  BNB Chain has accepted no count yet.');
  } else {
    const then = countAt(payments, Number(on.lastHeight));
    const same = then.gifts === Number(on.gifts) && then.root === on.giftsRoot;
    if (!same) different++;
    lines.push(`  at Zcash block ${on.lastHeight}: my count is ${then.gifts} gifts, ${fromZat(then.heldZat)} ZEC held`);
    lines.push(`  BNB Chain accepted ${on.gifts} gifts with the ${same ? 'SAME' : 'DIFFERENT'} fingerprint of the gift list`);
    lines.push(`  highest balance BNB Chain has seen: ${fromZat(on.peakHeld)} ZEC. Match paid: ${fromZat(on.paid)} of ${fromZat(on.locked)} pZEC`);
    if (on.paid > on.peakHeld) { different++; lines.push('  WRONG: more match was paid than the cause ever held'); }
  }
  lines.push(`  now, at Zcash block ${tip}: ${now.gifts} gifts, ${fromZat(now.heldZat)} ZEC held`);
  console.log(lines.join('\n') + '\n');
}
console.log(different ? `${different} things do not match. Challenge the count.` : 'Everything matches.');
// Let the open connections close by themselves. A hard exit trips an error in Node on Windows.
provider.destroy();
process.exitCode = different ? 1 : 0;
