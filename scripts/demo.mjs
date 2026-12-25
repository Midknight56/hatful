// One command for a practice round on this computer.
//   npm run demo            A whole round in half a minute. Zcash is invented, so you need no wallet
//                           and no network, and the page says so.
//   npm run demo -- zcash   The same page on the real Zcash practice network. Gifts come from your
//                           own wallet, or from a house wallet (see docs/RUN.md).
// In both, a local test chain stands in for BNB Chain. Stop it with Ctrl+C. All that it started stops too.
import { execFileSync, spawn } from 'node:child_process';
import { loadEnv } from '../server/env.mjs';
import { networkOf, root } from '../server/config.mjs';

loadEnv();
const real = process.argv[2] === 'zcash';
const PORT = Number(process.env.PORT || 4880);
const PAGE = `http://127.0.0.1:${PORT}/api/round`;
const local = networkOf('local');
const kids = [];
const say = (t) => console.log('[demo] ' + t);

function start(name, command, env = {}) {
  const child = spawn(command, { cwd: root(), env: { ...process.env, ...env }, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const show = (d) => String(d).split(/\r?\n/).filter((l) => l.trim()).forEach((l) => console.log(`[${name}] ${l}`));
  // Every pipe must be read, or the child stops when its pipe is full. The chain writes a line for each request.
  for (const pipe of [child.stdout, child.stderr]) name === 'page' ? pipe.on('data', show) : pipe.resume();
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
    const r = await fetch(url, { ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(2500) });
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

try {
  if (await up(PAGE)) throw new Error(`something already answers on port ${PORT}. Stop it first, or set PORT`);
  const house = process.env.ZCASH_HOUSE_RPC;
  if (real && house && process.env.ZCASH_HOUSE_START && !(await up(house))) { // it answers 401 without a password: that means it is up
    say('starting the house wallet');
    start('house wallet', process.env.ZCASH_HOUSE_START);
    await waitFor('the house wallet', () => up(house), 60);
  }
  const chainUp = () => up(local.rpc, { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
  if (await chainUp()) throw new Error(`something already answers at ${local.rpc}. Stop it first`);
  say('starting a local test chain');
  start('test chain', 'npx hardhat node --hostname 127.0.0.1 --port ' + new URL(local.rpc).port);
  await waitFor('the test chain', chainUp, 60);
  say('putting a fresh round on it');
  execFileSync('node', ['scripts/deploy.mjs', 'local'], { cwd: root(), stdio: 'ignore' });
  if (real) say('reading the Zcash practice network. The first time this takes about a minute');
  start('page', 'node server/server.mjs local', { PORT: String(PORT), HATFUL_MIXNET: '', HATFUL_PUBLIC: '', HATFUL_TEST_ZCASH: real ? '' : '1', HATFUL_TEST_BLOCK_SECONDS: '8' });
  await waitFor('the page', () => up(PAGE), 240);
  say(`ready. Open http://localhost:${PORT} in a browser. Press Ctrl+C here to stop.`);
} catch (e) {
  say('could not start: ' + e.message);
  stopAll();
  process.exit(1);
}
