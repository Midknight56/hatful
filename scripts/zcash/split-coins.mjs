// Splits the coins of the house wallet into equal parts, with one payment to itself.
// A Zcash wallet spends a whole part and gets the change back a few blocks later. With one part it
// can give one gift every few minutes. With ten parts it can give ten gifts at once.
// Usage: node scripts/zcash/split-coins.mjs [parts]
import { loadEnv } from '../../server/env.mjs';
import { houseWallet } from '../../server/zcash-source.mjs';

loadEnv();
const parts = Number(process.argv[2] || 10);
const house = houseWallet();
if (!house) throw new Error('set ZCASH_HOUSE_RPC and ZCASH_HOUSE_PASSWORD first (see docs/RUN.md)');
const { ready } = await house.money();
const each = Math.floor(((ready - 0.001) / parts) * 1e5) / 1e5; // the rest pays the fee
if (each < 0.001) throw new Error(`${ready} ZEC is too little for ${parts} parts`);
const outputs = [];
for (let i = 0; i < parts; i++) { // the wallet gives a new address of its own each time
  outputs.push({ address: (await house.call('z_getaddressforaccount', [0])).address, amount: each });
}
console.log(`${parts} parts of ${each} ZEC each. Payment ${await house.send(outputs)}`);
