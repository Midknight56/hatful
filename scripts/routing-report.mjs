// Makes the routing report: where the keeper's network traffic goes, with proof.
// It runs the keeper's real BNB Chain reads through the Nym mixnet and writes docs/ROUTING-REPORT.md
// with four parts: the outbound flows, the source address check, the bypass check and the latency.
// It only reads. It sends no transaction and needs no coins.
// Usage: node scripts/routing-report.mjs [bscTestnet]
import fs from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv } from '../server/env.mjs';
import { networkOf, root } from '../server/config.mjs';
import { startMixnet } from '../server/mixnet.mjs';

loadEnv();
const net = process.argv[2] || 'bscTestnet';
const cfg = networkOf(net);
if (/127\.0\.0\.1|localhost/.test(cfg.rpc)) throw new Error('the mixnet cannot reach a chain on this computer. Use bscTestnet.');
const RUNS = Number(process.env.REPORT_RUNS || 3);
const ECHO = ['https://api.ipify.org', 'https://icanhazip.com', 'https://checkip.amazonaws.com'];
const WATCHED = '0x6C8aA93040131741C64Ad6A07Bb2FF73214Ca5B6'; // the practice organizer address, public
const guard = setTimeout(() => { console.error('gave up after 5 minutes'); process.exit(2); }, 300000);

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const timed = async (fn) => { const t = performance.now(); await fn(); return Math.round(performance.now() - t); };
const isIp = (s) => /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:.]+$/i.test(s);
async function sourceIp(fetchFn, url) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('echo service answered ' + res.status);
  const ip = (await res.text()).trim();
  if (!isIp(ip)) throw new Error('not an address');
  return ip;
}

const mixnet = await startMixnet();
console.log(`tunnel ready after ${mixnet.setupMs} ms`);

// ---- the keeper's flows, through the mixnet ----
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
const deployed = fs.existsSync(root(`deployments/${net}.json`)) ? JSON.parse(fs.readFileSync(root(`deployments/${net}.json`), 'utf8')) : null;
const flows = [
  { name: 'ethers eth_blockNumber: the keeper reads the newest block', method: 'eth_blockNumber', params: [], run: () => provider.getBlockNumber() },
  { name: 'ethers eth_getBalance: the poster checks its fee coins', method: 'eth_getBalance', params: [WATCHED, 'latest'], run: () => provider.getBalance(WATCHED) },
  { name: 'ethers eth_gasPrice: the poster reads the fee price', method: 'eth_gasPrice', params: [], run: () => provider.send('eth_gasPrice', []) },
];
if (deployed) {
  const abi = JSON.parse(fs.readFileSync(root('artifacts/contracts/Hatful.sol/Hatful.json'), 'utf8')).abi;
  const hat = new ethers.Contract(deployed.hatful, abi, provider);
  const data = hat.interface.encodeFunctionData('getCause', [1]);
  flows.push({ name: 'ethers eth_call: the keeper reads a cause from the round contract', method: 'eth_call', params: [{ to: deployed.hatful, data }, 'latest'], run: () => hat.getCause(1) });
} else {
  flows.push({ name: 'ethers eth_getCode: the keeper looks for the round contract', method: 'eth_getCode', params: [WATCHED, 'latest'], run: () => provider.getCode(WATCHED) });
}

const firstCallMs = await timed(flows[0].run); // the first call to a host also pays for the name lookup and the TLS setup
for (const f of flows) {
  f.mixnet = [];
  for (let i = 0; i < RUNS; i++) f.mixnet.push(await timed(f.run));
  console.log(`${f.method} through the mixnet: ${f.mixnet.join(', ')} ms`);
}

// ---- source address, through the mixnet (still the app phase) ----
let echo = null;
let viaMixnet = null;
for (const url of ECHO) {
  try { viaMixnet = await sourceIp(mixnet.mixFetch, url); echo = url; break; } catch { /* try the next echo service */ }
}
const bypasses = mixnet.bypasses(); // taken before any request that is direct on purpose

// ---- the control: one direct request on purpose. The watch must catch it. ----
mixnet.setPhase('control');
const rpcHost = new URL(cfg.rpc).hostname;
const direct = (method, params) => fetch(cfg.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) }).then((r) => r.json());
await direct('eth_chainId', []);
const caught = mixnet.connections.some((c) => c.phase === 'control' && c.host === rpcHost);

// ---- the direct baseline, for the latency table and the address check ----
mixnet.setPhase('baseline');
for (const f of flows) {
  f.direct = [];
  for (let i = 0; i < RUNS; i++) f.direct.push(await timed(() => direct(f.method, f.params)));
}
let directIp = null;
if (echo) { try { directIp = await sourceIp(fetch, echo); } catch { /* stays unknown */ } }
const differ = Boolean(viaMixnet && directIp && viaMixnet !== directIp);

// The Zcash link is checked by scripts/zcash/nym-proxy-check.sh, inside Linux, where the wallet server runs.
const zfile = root('docs/zcash-link-check.json');
const zlink = fs.existsSync(zfile) ? JSON.parse(fs.readFileSync(zfile, 'utf8')) : null;

// ---- write the report. This computer's own address is never written down. ----
const hosts = {};
for (const c of mixnet.connections.filter((x) => x.phase === 'setup')) hosts[`${c.host}:${c.port}`] = (hosts[`${c.host}:${c.port}`] || 0) + 1;
const tunnelRows = Object.entries(hosts).map(([h, n]) => `| ${h.replace(/^[^.:]+(\.[^:]+:\d+)$/, (m, rest) => (/nymtech|nym\.com/.test(m) ? m : 'entry gateway' + rest.replace(/^\.[^:]+/, '')))} (setup) | ${n} |`);
const pass = bypasses.length === 0 && caught && differ;
const lines = [
  `# Routing report: the Hatful keeper on ${cfg.label}`,
  '',
  `Made by \`node scripts/routing-report.mjs ${net}\` on ${new Date().toISOString().slice(0, 10)}. Node ${process.version}. The tunnel was ready after ${mixnet.setupMs} ms.`,
  'The keeper is the program that counts gifts and posts the count on BNB Chain. This report covers its calls to BNB Chain. It only read: no transaction was sent.',
  '',
  '## 1. Outbound flows',
  '',
  '| Flow | Route | Reason for clearnet |',
  '|---|---|---|',
  ...flows.map((f) => `| ${f.name} | mixnet | |`),
  `| The source address question to an echo service (${echo ?? 'none answered'}) | mixnet | |`,
  '| The Nym topology service and the entry gateway | clearnet | The tunnel itself: the client must reach the mixnet first. The gateway sees this address, not the destinations. |',
  '| The local wallet server that holds the public counting keys (127.0.0.1) | local | It never leaves this computer. |',
  zlink ? `| The wallet server's link to the Zcash light server (\`${zlink.lightServer}\`), where it reads the gifts | mixnet | Through Nym's SOCKS proxy client. See part 5. |`
    : '| The wallet server\'s own link to the Zcash light server | clearnet | It runs in another program. Start it with its proxy setting and run `scripts/zcash/nym-proxy-check.sh` to route it. |',
  '| One direct request to the chain, on purpose | clearnet | The control for part 3. |',
  '| The direct baseline for part 2 and part 4 | clearnet | Made on purpose, after the app\'s work, to compare. |',
  '',
  `## 2. Source address seen by an echo service (${echo ?? 'none answered'})`,
  '',
  '| Path | Address |',
  '|---|---|',
  `| Mixnet | ${viaMixnet ?? 'no answer'} |`,
  `| Direct | ${directIp ? '203.0.113.7 (a stand in: the real address is not written down)' : 'no answer'} |`,
  '',
  `Result: ${differ ? 'PASS, the two addresses differ' : 'FAIL, the check could not show two different addresses'}`,
  '',
  '## 3. Bypass check',
  '',
  'Mechanism: the `net.client.socket` channel of Node.js. It reports every new TCP connection of this program. After the tunnel is up, a connection to any host that is not a tunnel host is a bypass.',
  '',
  '| Host | Connections |',
  '|---|---|',
  ...tunnelRows,
  ...bypasses.map((c) => `| ${c.host}:${c.port} (app) | 1 |`),
  '',
  `Result: ${bypasses.length === 0 ? 'PASS, no new TCP connection to a host other than the tunnel hosts while the keeper did its work' : 'FAIL, direct connections to ' + [...new Set(bypasses.map((c) => c.host))].join(', ')}`,
  `Control: one direct request to \`${rpcHost}\` was made on purpose after the work. The check ${caught ? 'caught it' : 'DID NOT catch it'}.`,
  'Limits: the tunnel hosts are allowed after setup. Sockets that are used again, UDP and other threads do not show. The check finds a bypass, it does not stop it, so a run with a bypass fails.',
  '',
  `## 4. Latency (median of ${RUNS} runs)`,
  '',
  '| Flow | Mixnet ms | Direct ms |',
  '|---|---|---|',
  ...flows.map((f) => `| ${f.name} | ${median(f.mixnet)} | ${median(f.direct)} |`),
  '',
  `Tunnel setup: ${mixnet.setupMs} ms, once for each start of the program. The first call to the chain after setup took ${firstCallMs} ms.`,
  '',
  ...(zlink ? [
    '## 5. The Zcash side: a hidden pool client that protects its network data',
    '',
    `The keeper reads the gifts from a wallet server that holds only public counting keys. That wallet server is started with \`--proxy\`, so its link to the Zcash light server goes through Nym's SOCKS proxy client. Checked on ${zlink.date} with \`scripts/zcash/nym-proxy-check.sh\`.`,
    '',
    '| Check | Result |',
    '|---|---|',
    `| Newest Zcash block through the mixnet, and direct | ${zlink.tipThroughMixnet} and ${zlink.tipDirect} |`,
    `| Time for that question through the mixnet, and direct | ${zlink.throughMixnetMs} ms and ${zlink.directMs} ms |`,
    `| Address an echo service saw through the proxy | ${zlink.echoThroughMixnet} (it differs from the direct address: ${zlink.addressDiffers}) |`,
    `| With a proxy address where nothing listens, the wallet server fails and does not go direct | ${zlink.failsClosedWithoutProxy} |`,
    '',
  ] : []),
  `Overall: ${pass ? 'PASS' : 'FAIL'}`,
  '',
];
fs.writeFileSync(root('docs/ROUTING-REPORT.md'), lines.join('\n'));
console.log(`\nsource address differs: ${differ} | bypasses: ${bypasses.length} | control caught: ${caught}`);
console.log(`wrote docs/ROUTING-REPORT.md: ${pass ? 'PASS' : 'FAIL'}`);
clearTimeout(guard);
await mixnet.stop();
process.exit(pass ? 0 : 1);
