// Count it yourself. This reads every Zcash block since the round began from a public light server,
// opens the gifts with the causes' public counting keys, and compares the result with what the
// contract on BNB Chain has accepted. It needs no wallet, it sends nothing and it can spend nothing.
// Usage: node scripts/recount.mjs [network] [--second]
//   network    local, or bscTestnet (when you leave it out)
//   --second   asks a wallet server that other people wrote (zecd) for the same counts at many
//              blocks, and writes docs/second-opinion.json. See docs/RUN.md for how to run one.
import fs from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv, need } from '../server/env.mjs';
import { loadRound, networkOf, root, providerOf } from '../server/config.mjs';
import { countAt, fromZat, sameTally } from '../count/gifts.mjs';
import { Book, LIGHT_SERVERS, LightServer, loadCounter } from '../count/zcash.mjs';
import { Zecd, readSecret } from '../count/zecd.mjs';
import { LIST_ABI } from '../server/agent.mjs';

loadEnv();
const net = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'bscTestnet';
const cfg = networkOf(net);
const { chain, zcash, abis } = loadRound(net);
const provider = providerOf(cfg);
const hat = new ethers.Contract(chain.hatful, abis.hatful, provider);
const board = await hat.board();
const causes = chain.causes.map((c) => ({ ...c, key: zcash.causes.find((z) => z.wallet === c.wallet).key }));

const from = Number(board.openHeight);
const url = process.env.ZCASH_LIGHT_SERVER || LIGHT_SERVERS[zcash.network];
const server = new LightServer({ url });
const book = new Book({ counter: await loadCounter(fs.readFileSync(root('counter/counter.wasm'))), server, causes, from });
const tip = await server.tip();
console.log(`Round ${chain.hatful} on ${cfg.label}. Counting blocks ${from} to ${tip} from ${url} with the public keys only.`);
const t0 = Date.now();
await book.readTo(tip);
console.log(`Read ${book.read.blocks} blocks and tried ${book.read.actions} sealed notes in ${((Date.now() - t0) / 1000).toFixed(1)} seconds.\n`);

let different = 0;
const gifts = (n) => `${n} gift${Number(n) === 1 ? '' : 's'}`;
const wrong = (text) => { different += 1; return text; };
for (const c of causes) {
  const on = board.causes[c.id - 1];
  // The key on the chain is a fingerprint. It must be the fingerprint of the key we count with.
  const keyOk = ethers.sha256(ethers.toUtf8Bytes(c.key)) === on.keyHash;
  const now = book.count(c.id);
  const lines = [c.name, `  the counting key fits its fingerprint on BNB Chain: ${keyOk ? 'yes' : wrong('NO')}`];
  if (Number(on.lastHeight) === 0) {
    lines.push('  BNB Chain has accepted no count yet.');
  } else {
    const then = book.count(c.id, Number(on.lastHeight));
    const same = then.gifts === Number(on.gifts) && then.root === on.giftsRoot && then.passRoot === on.passRoot && then.heldZat <= on.peakHeld;
    lines.push(`  at Zcash block ${on.lastHeight} I count ${gifts(then.gifts)} and ${fromZat(then.heldZat)} ZEC. BNB Chain accepted ${gifts(on.gifts)}, and its list has ${same ? 'the SAME fingerprint' : wrong('ANOTHER fingerprint')}.`);
    lines.push(`  match paid: ${ethers.formatUnits(on.paid, 8 + String(board.unitsPerZat).length - 1)} of ${ethers.formatUnits(on.locked, 8 + String(board.unitsPerZat).length - 1)} pZEC`);
    if (on.paid / board.unitsPerZat > on.peakHeld) lines.push(wrong('  WRONG: more match was paid than the cause ever held'));
  }
  lines.push(`  now, at block ${tip}: ${gifts(now.gifts)}, ${fromZat(now.heldZat)} ZEC held`);
  console.log(lines.join('\n') + '\n');
}

// Anyone may post a count. This tells which ones came from the keeper that BNB Chain's public list of agents names.
if (chain.agent) {
  const wallet = await new ethers.Contract(chain.agent.list, LIST_ABI, provider).getAgentWallet(chain.agent.id);
  const newest = Number(board.postTotal);
  const posts = await Promise.all(Array.from({ length: Math.min(newest, 50) }, (_, i) => hat.getPost(newest - i)));
  console.log(`Agent ${chain.agent.id} in the public list posted ${posts.filter((p) => p.poster === wallet).length} of the last ${posts.length} counts.\n`);
}

if (process.argv.includes('--second')) {
  const password = readSecret(need('ZCASH_COUNTER_PASSWORD'));
  const rows = [];
  for (const c of causes) {
    const wallet = new Zecd({ url: need('ZCASH_COUNTER_RPC'), password, wallet: c.wallet });
    const last = Math.min(tip, await wallet.height());
    const payments = (await wallet.payments()).filter((p) => p.blockheight >= from); // older gifts belong to no round, or to another one
    // At each block where something happened, one block before it, and at the newest block of both.
    const changes = book.notes.filter((n) => n.cause === c.id).flatMap((n) => [n.height, n.spentAt]).filter(Boolean);
    const heights = [...new Set([...changes.flatMap((h) => [h - 1, h]), last])].filter((h) => h >= from && h <= last).sort((a, b) => a - b);
    for (const height of heights) {
      const [mine, theirs] = [book.count(c.id, height), countAt(payments, height)];
      rows.push({ cause: c.name, height, ours: { gifts: mine.gifts, zec: fromZat(mine.heldZat) }, theirs: { gifts: theirs.gifts, zec: fromZat(theirs.heldZat) }, sameFingerprint: mine.root === theirs.root, same: sameTally(mine, theirs) });
    }
  }
  const bad = rows.filter((r) => !r.same);
  different += bad.length;
  for (const r of rows) console.log(`${r.same ? 'same     ' : 'DIFFERENT'}  block ${r.height}  ${r.cause}: ours ${gifts(r.ours.gifts)} and ${r.ours.zec} ZEC, theirs ${gifts(r.theirs.gifts)} and ${r.theirs.zec} ZEC`);
  fs.writeFileSync(root('docs/second-opinion.json'), JSON.stringify({
    what: 'The same counts from two programs: our counter (counter/) and zecd, the open source Zcash wallet server of Valar Group (github.com/valargroup/zecd). Other people wrote zecd. Both open the sealed notes with the Zcash project\'s own library (orchard). Everything else is separate: how they read blocks, how they keep the books, how they add up.',
    made: new Date().toISOString(), round: chain.hatful, network: cfg.label, blocks: [from, tip], compared: rows.length, same: rows.length - bad.length, different: bad.length, rows,
  }, null, 2) + '\n');
  console.log(`\n${rows.length - bad.length} of ${rows.length} counts are the same in both programs. Written to docs/second-opinion.json.\n`);
}
console.log(different ? `${different} things do not fit. Challenge the count.` : 'Everything fits.');
provider.destroy(); // a hard exit trips an error in Node on Windows
process.exitCode = different ? 1 : 0;
