// Asks BNB Chain and Zcash for every number in the README and the entry texts: contracts must have code,
// transactions must be there and must have worked, and Zcash must know each payment.
// Usage: node scripts/check-proof.mjs [file ...]        (README.md when you name no file)
import fs from 'node:fs';
import { networkOf, providerOf, root } from '../server/config.mjs';
import { LIGHT_SERVERS, LightServer } from '../count/light-server.mjs';

const provider = providerOf(networkOf('bscTestnet'));
const light = new LightServer({ url: LIGHT_SERVERS.test });
const files = process.argv.slice(2).length ? process.argv.slice(2) : ['README.md'];
const text = files.map((f) => fs.readFileSync(root(f), 'utf8')).join('\n');
const every = (form) => [...new Set([...text.matchAll(form)].map((m) => m[1]))];

const ask = {
  contract: { list: every(/(?<![0-9a-zA-Z])(0x[0-9a-fA-F]{40})(?![0-9a-zA-Z])/g), see: async (a) => { const code = await provider.getCode(a); return code !== '0x' && `${code.length / 2 - 1} bytes of code`; } },
  transaction: { list: every(/(?<![0-9a-zA-Z])(0x[0-9a-f]{64})(?![0-9a-zA-Z])/g), see: async (h) => { const r = await provider.getTransactionReceipt(h); return r?.status === 1 && `worked, block ${r.blockNumber}`; } },
  payment: { list: every(/(?<![0-9a-zA-Z])([0-9a-f]{64})(?![0-9a-zA-Z])/g), see: async (t) => `${(await light.transaction(t)).length} bytes on Zcash` }, // it throws when Zcash does not know it
};
let faults = 0;
for (const [kind, { list, see }] of Object.entries(ask)) {
  for (const one of list) {
    const said = await see(one).catch((e) => { console.log('   ', e.shortMessage || e.message); return false; });
    if (!said) faults += 1;
    console.log(`${said ? 'pass' : 'FAIL'}  ${kind} ${one}  ${said || 'is not there, or did not work'}`);
  }
}
console.log(faults ? `${faults} numbers are wrong` : 'every number is on its chain');
provider.destroy();
process.exitCode = faults ? 1 : 0;
