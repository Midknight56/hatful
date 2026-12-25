// Makes the counting key that a cause publishes, from the full viewing key of its Zcash wallet.
// A full viewing key can show more than a giving round needs: the older hidden pool and the open
// addresses. The counting key shows the one part that is counted. Neither key can spend.
// Usage:
//   node scripts/counting-key.mjs uview1...       prints the counting key
//   ... | node scripts/counting-key.mjs           the same for every key in a text, such as the
//                                                 answer of scripts/zcash/setup-practice-round.sh
import fs from 'node:fs';
import { loadCounter } from '../count/zcash.mjs';
import { root } from '../server/config.mjs';

const counter = await loadCounter(fs.readFileSync(root('counter/counter.wasm')));
const text = process.argv[2] ?? fs.readFileSync(0, 'utf8');
process.stdout.write(text.trim().replace(/uview(test)?1[0-9a-z]+/g, (key) => counter.countingKey(key)) + '\n');
