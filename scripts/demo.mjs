// One command for a practice round on this computer:  npm run demo
// It starts what is not running yet, in this order:
//   1. the two Zcash practice wallet servers (only if .env.local says how to start them),
//   2. a local test chain that stands in for BNB Chain,
//   3. a fresh round on that chain,
//   4. the Hatful server and page.
// Stop it with Ctrl+C. Everything it started stops with it.
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import { loadEnv } from '../server/env.mjs';
import { networkOf, root } from '../server/config.mjs';

loadEnv();
const PORT = Number(process.env.PORT || 4880);
const kids = [];
const say = (t) => console.log('[demo] ' + t);

function start(name, command) {
  const child = spawn(command, { cwd: root(), shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const show = (d) => String(d).split(/\r?\n/).filter((l) => l.trim() && !l.includes('Failed to translate')).forEach((l) => console.log(`[${name}] ${l}`));
  // Every pipe must be read, or the child stops when its pipe is full. The chain writes a line for each request.
  if (name === 'page') { child.stdout.on('data', show); child.stderr.on('data', show); } else { child.stdout.resume(); child.stderr.resume(); }
  child.on('exit', (code) => { if (!stopping) say(`${name} stopped (code ${code})`); });
  kids.push(child);
}
let stopping = false;
function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const k of kids) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' });
      else k.kill('SIGTERM');
    } catch { /* already gone */ }
  }
}
process.on('SIGINT', () => { stopAll(); process.exit(0); });
process.on('exit', stopAll);

async function up(url, body) {
  try {
    const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(2500) } : { signal: AbortSignal.timeout(2500) });
    return r.status < 500;
  } catch { return false; }
}
async function waitFor(what, test, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not come up in ${seconds} seconds`);
}

const zcash = JSON.parse(fs.readFileSync(root('deployments/zcash-practice.json'), 'utf8'));
const counterUrl = process.env.ZCASH_COUNTER_RPC || 'http://127.0.0.1:' + zcash.counterPort;
const houseUrl = process.env.ZCASH_HOUSE_RPC;
const local = networkOf('local');
const rpcUp = () => up(local.rpc, { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });

try {
  // The Nym proxy comes first when the counter is set to use it, or the counter cannot reach its light server.
  const portOpen = (port) => new Promise((done) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); done(true); });
    s.on('error', () => done(false));
  });
  if (process.env.ZCASH_NYM_START && !(await portOpen(1080))) {
    say('starting the Nym proxy for the Zcash counter');
    start('nym', process.env.ZCASH_NYM_START);
    await waitFor('the Nym proxy', () => portOpen(1080), 90);
  }
  // A wallet server answers 401 without a password. That still means it is up.
  if (!(await up(counterUrl))) {
    if (!process.env.ZCASH_COUNTER_START) throw new Error('the look-only counter is not running. Start it, or set ZCASH_COUNTER_START in .env.local (see docs/RUN.md)');
    say('starting the look-only Zcash counter');
    start('counter', process.env.ZCASH_COUNTER_START);
    await waitFor('the Zcash counter', () => up(counterUrl), 60);
  }
  if (houseUrl && !(await up(houseUrl)) && process.env.ZCASH_HOUSE_START) {
    say('starting the house wallet');
    start('house', process.env.ZCASH_HOUSE_START);
    await waitFor('the house wallet', () => up(houseUrl), 60);
  }
  let fresh = false;
  if (!(await rpcUp())) {
    say('starting a local test chain');
    start('chain', 'npx hardhat node --hostname 127.0.0.1 --port 8545');
    await waitFor('the test chain', rpcUp, 60);
    fresh = true;
  }
  if (fresh || !fs.existsSync(root('deployments/local.json'))) {
    say('putting a fresh round on the test chain');
    if (!fs.existsSync(root('artifacts/contracts/Hatful.sol/Hatful.json'))) execFileSync('npx hardhat compile', { cwd: root(), shell: true, stdio: 'ignore' });
    execFileSync('node', ['scripts/deploy.mjs', 'local'], { cwd: root(), stdio: 'ignore' });
  }
  if (await up(`http://127.0.0.1:${PORT}/api/round`)) throw new Error(`something already answers on port ${PORT}. Stop it first, or set PORT`);
  start('page', 'node server/server.mjs local');
  await waitFor('the page', () => up(`http://127.0.0.1:${PORT}/api/round`), 60);
  say(`ready. Open http://localhost:${PORT} in a browser. Press Ctrl+C here to stop.`);
} catch (e) {
  say('could not start: ' + e.message);
  stopAll();
  process.exit(1);
}
