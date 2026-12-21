// The automated play-through. It starts its own test chain, its own server (with an invented Zcash
// network) and a hidden browser. Then it uses the page like a visitor does:
//   the happy path, the bad paths, a cheater, and a measure of every button on six screen sizes.
// Run: npm run e2e
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ethers } from 'ethers';
import { networkOf, root } from '../server/config.mjs';

const PORT = 4899;
const BASE = `http://localhost:${PORT}`;
const OUT = root('e2e/out');
fs.mkdirSync(OUT, { recursive: true });

// ---- helpers to start and stop the test world ----
const kids = [];
function start(name, command, env = {}) {
  const log = fs.createWriteStream(path.join(OUT, name + '.log'));
  const child = spawn(command, { cwd: root(), env: { ...process.env, ...env }, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  kids.push(child);
  return child;
}
function stopAll() {
  for (const k of kids) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' });
      else k.kill('SIGTERM');
    } catch { /* already gone */ }
  }
}
async function until(what, test, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try { last = await test(); if (last) return last; } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`waited ${seconds} s for: ${what} (last: ${String(last).slice(0, 160)})`);
}
function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base).filter((n) => n.startsWith('chromium-')).sort().reverse()) {
      const exe = path.join(base, d, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

// ---- the list of checks ----
const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log('  pass  ' + name);
  } catch (e) {
    results.push({ name, ok: false, why: e.message });
    console.log('  FAIL  ' + name + '\n        ' + e.message.split('\n')[0]);
  }
}
const sameText = (got, want) => { if (!String(got).includes(want)) throw new Error(`wanted "${want}", got "${String(got).slice(0, 200)}"`); };

// Runs inside the page. Returns a list of layout faults in plain words.
function measure() {
  const faults = [];
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) faults.push(`the page is wider than the screen (${document.documentElement.scrollWidth} > ${vw})`);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (e) => `"${e.textContent.trim().slice(0, 30)}"`;
  // While a sheet is open, only its own buttons can be pressed, so only those are measured.
  const scope = document.querySelector('dialog[open]') || document;
  const buttons = [...scope.querySelectorAll('.btn')].filter(seen);
  for (const b of buttons) {
    const r = b.getBoundingClientRect();
    if (r.left < 15.5 || r.right > vw - 15.5) faults.push(`${label(b)} is closer than 16 px to the screen edge`);
    if (b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1) faults.push(`${label(b)} text does not fit inside its button`);
    const cs = getComputedStyle(b);
    if (parseFloat(cs.paddingLeft) < 8 || parseFloat(cs.paddingTop) < 8) faults.push(`${label(b)} has less than 8 px of padding`);
    const box = b.closest('.cause, .panel, .sheet-in');
    if (box) {
      const c = box.getBoundingClientRect();
      if (r.left < c.left + 8 || r.right > c.right - 8) faults.push(`${label(b)} leaves its box`);
    }
  }
  for (let i = 0; i < buttons.length; i++) {
    for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i].getBoundingClientRect();
      const b = buttons[j].getBoundingClientRect();
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlapX > 0 && overlapY > 0) faults.push(`${label(buttons[i])} and ${label(buttons[j])} overlap`);
      else if (overlapY > 0 && overlapX > -11.5) faults.push(`${label(buttons[i])} and ${label(buttons[j])} are closer than 12 px, side by side`);
      else if (overlapX > 0 && overlapY > -11.5) faults.push(`${label(buttons[i])} and ${label(buttons[j])} are closer than 12 px, one above the other`);
    }
  }
  for (const card of document.querySelectorAll('.cause')) {
    const stamp = card.querySelector('.stamp');
    const h = card.querySelector('h2');
    if (stamp && h.firstChild) {
      const range = document.createRange();
      range.selectNodeContents(h);
      const a = range.getBoundingClientRect();
      const b = stamp.getBoundingClientRect();
      if (Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)) faults.push(`the stamp covers the name ${label(h)}`);
    }
    for (const f of card.querySelectorAll('.fig b')) if (f.scrollWidth > f.clientWidth + 1) faults.push(`the figure ${label(f)} is cut off`);
  }
  return faults;
}

// ---- go ----
let browser;
try {
  const cfg = networkOf('test');
  start('chain', 'npx hardhat node --hostname 127.0.0.1 --port 8546');
  const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
  await until('the test chain', () => provider.getBlockNumber().then(() => true), 60);
  execFileSync('node', ['scripts/deploy.mjs', 'test'], { cwd: root(), stdio: 'ignore' });
  start('server', 'node server/server.mjs test', { HATFUL_TEST_ZCASH: '1', HATFUL_TEST_BLOCK_SECONDS: '2', PORT: String(PORT), PASS_SECONDS: '1' });
  await until('the server', () => fetch(BASE + '/api/round').then((r) => r.ok), 40);

  const exe = findBrowser();
  browser = await chromium.launch({ headless: true, args: ['--mute-audio'], ...(exe ? { executablePath: exe } : { channel: 'chrome' }) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // A stand in for the visitor's own BNB Chain wallet. It sends every request to the test chain,
  // which signs for its own test account. It has no Zcash side, so NoirWallet is still "not here".
  const walletAccount = ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', '', "m/44'/60'/0'/0/10").address;
  await context.addInitScript(([rpc, account]) => {
    window.ethereum = {
      request: async ({ method, params = [] }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
        if (method === 'eth_sendTransaction') params = [{ ...params[0], from: account }];
        const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
        const j = await r.json();
        if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
        return j.result;
      },
    };
  }, [cfg.rpc, walletAccount]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // A refused request is logged by the browser. The 429 ("please wait") is one this play-through asks for.
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('status of 429')) pageErrors.push(m.text()); });
  await page.goto(BASE);
  await page.waitForSelector('.cause');
  const card = page.locator('#cause-1');
  const sheet = page.locator('#give');
  const api = async (p, body) => {
    const r = await fetch(BASE + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return { status: r.status, body: await r.json() };
  };

  console.log('\nThe happy path');
  await check('the page shows three causes, and says that this is a test', async () => {
    if (await page.locator('.cause').count() !== 3) throw new Error('not three causes');
    sameText(await page.locator('#notice').textContent(), 'TEST MODE');
  });
  await check('a sponsor locks a match of 0.01 for the first cause', async () => {
    await card.getByRole('button', { name: 'Lock a match' }).click();
    await card.locator('.matchways .row').nth(1).getByRole('button', { name: '0.01 pZEC' }).click(); // the house sponsor's row
    await until('the locked match on the card', async () => (await card.locator('.match-top').textContent()).includes('0.01 pZEC'));
  });
  await check('a visitor drops a gift of 0.001 and gets its payment number', async () => {
    await card.getByRole('button', { name: 'Give', exact: true }).click();
    await sheet.getByText('0.001 ZEC').click();
    await sheet.getByRole('button', { name: 'Drop a practice gift' }).click();
    await until('the payment number', async () => /Sent\. Payment number [0-9a-f]{64}/.test(await sheet.locator('#give-result').textContent()));
  });
  await check('a second gift in a hurry is told to wait', async () => {
    await sheet.getByRole('button', { name: 'Drop a practice gift' }).click();
    await until('the wait message', async () => (await sheet.locator('#give-result').textContent()).includes('please wait 10 seconds'));
    await sheet.getByRole('button', { name: 'Close' }).click();
  });
  await check('the gift is counted on BNB Chain, and the match is paid one for one', async () => {
    await until('the "counted on BNB Chain" mark', async () => (await card.locator('.chip.on').count()) === 1, 40);
    sameText(await card.locator('.match-nums').textContent(), '0.001 paid to the cause');
    sameText(await card.locator('.match-nums').textContent(), '0.009 still locked');
    if (!(await card.locator('.stamp').isVisible())) throw new Error('no COUNTED, NOT NAMED stamp');
    sameText(await card.locator('.fig').nth(2).textContent(), '0names');
  });
  await check('BNB Chain itself says that the gift is in the count', async () => {
    await card.getByRole('button', { name: 'Ask BNB Chain' }).click();
    await until('the answer of BNB Chain', async () => (await card.locator('.check').textContent()).includes('BNB Chain says: this gift is in the accepted count'));
  });
  await check('the history tells it in plain words', async () => {
    await until('the payout in the history', async () => (await page.locator('#events').textContent()).includes('0.001 pZEC of match was paid to Books for a school.'));
    sameText(await page.locator('#events').textContent(), 'A sponsor locked 0.01 pZEC of match for Books for a school.');
    sameText(await page.locator('#events').textContent(), 'The count for Books for a school became final.');
  });
  await check('a gift from my own wallet: the page gives the address and a wallet link with the size', async () => {
    await page.locator('#cause-2').getByRole('button', { name: 'Give', exact: true }).click();
    await sheet.getByText('0.002 ZEC').click();
    await sheet.getByRole('button', { name: 'Pay from my own Zcash wallet' }).click();
    const addr = await sheet.locator('#give-addr-text').textContent();
    if (!/^utest1[0-9a-z]{80,}$/.test(addr)) throw new Error('no practice address shown');
    sameText(await sheet.locator('#give-link').getAttribute('href'), `zcash:${addr}?amount=0.002`);
    await sheet.getByRole('button', { name: 'Close' }).click();
  });

  await check('a sponsor locks a match of 0.005 from their own BNB Chain wallet', async () => {
    const two = page.locator('#cause-2');
    await two.getByRole('button', { name: 'Lock a match' }).click();
    await two.locator('.matchways .row').first().getByRole('button', { name: '0.005 pZEC' }).click();
    await until('the locked match on the card', async () => (await two.locator('.match-top').textContent()).includes('0.005 pZEC'), 40);
    sameText(await two.locator('.result').textContent(), 'You locked 0.005 pZEC from your wallet.');
    await until('the history line', async () => (await page.locator('#events').textContent()).includes('A sponsor locked 0.005 pZEC of match for A well for a village.'));
  });
  await check('paying with NoirWallet in a browser that has no NoirWallet says so in plain words', async () => {
    await page.locator('#cause-2').getByRole('button', { name: 'Give', exact: true }).click();
    await sheet.getByRole('button', { name: 'Pay with NoirWallet' }).click();
    await until('the plain message', async () => (await sheet.locator('#give-result').textContent()).includes('NoirWallet is not in this browser.'), 15);
    await sheet.getByRole('button', { name: 'Close' }).click();
  });

  console.log('\nThe bad paths');
  await check('a gift size that is not on the list is refused', async () => {
    const a = await api('/api/house-gift', { cause: 1, size: '0.123' });
    if (a.status !== 400) throw new Error('status ' + a.status);
    sameText(a.body.error, 'pick one of the gift sizes');
  });
  await check('a cause that does not exist is refused', async () => {
    const a = await api('/api/house-match', { cause: 99, amount: '0.005' });
    if (a.status !== 404) throw new Error('status ' + a.status);
  });
  await check('a question the server does not know gets a plain no', async () => {
    const a = await api('/api/nothing');
    if (a.status !== 404) throw new Error('status ' + a.status);
  });
  await check('a cheater posts a count that is far too high and gets nothing for it', async () => {
    const chain = JSON.parse(fs.readFileSync(root('deployments/test.json'), 'utf8'));
    const abi = JSON.parse(fs.readFileSync(root('artifacts/contracts/Hatful.sol/Hatful.json'), 'utf8')).abi;
    const cheater = ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', '', "m/44'/60'/0'/0/9").connect(provider);
    const hat = new ethers.Contract(chain.hatful, abi, cheater);
    await api('/api/house-match', { cause: 3, amount: '0.02' });
    await until('the match for cause 3', async () => (await hat.getCause(3)).locked === 2000000n);
    const tip = (await api('/api/round')).body.zcash.tip;
    await (await hat.postCount(3, tip, 500000000n, 50, ethers.ZeroHash, { value: await hat.bond() })).wait();
    await until('the counters to throw the count out', async () => (await page.locator('#events').textContent()).includes('The counters threw out a wrong count'), 40);
    const c = await hat.getCause(3);
    if (c.paid !== 0n) throw new Error('the cheater unlocked ' + c.paid);
    if ((await hat.bondOwed(cheater.address)) !== 0n) throw new Error('the cheater kept the bond');
  });
  await check('a cause moves its payout with a text signed the way a Zcash wallet signs, and BNB Chain checks it', async () => {
    const key = new ethers.SigningKey('0x' + '11'.repeat(31) + '42');
    const to = '0x00000000000000000000000000000000000000A1';
    const { text } = (await api(`/api/payout-text?cause=2&to=${to}`)).body;
    const pre = Buffer.from('Zcash Signed Message:\n');
    const msg = Buffer.from(text, 'utf8');
    const digest = ethers.sha256(ethers.sha256(Buffer.concat([Buffer.from([pre.length]), pre, Buffer.from([msg.length]), msg])));
    const s = key.sign(digest);
    const signature = ethers.concat([new Uint8Array([31 + s.yParity]), s.r, s.s]);
    const forged = ethers.concat([new Uint8Array([31 + s.yParity]), s.s, s.r]);
    const bad = await api('/api/move-payout', { cause: 2, to, signature: forged });
    if (bad.status !== 400) throw new Error('a forged signature got status ' + bad.status);
    await new Promise((r) => setTimeout(r, 3100));
    const wrongCause = await api('/api/move-payout', { cause: 1, to, signature });
    if (wrongCause.status !== 400) throw new Error('a cause with no key got status ' + wrongCause.status);
    sameText(wrongCause.body.error, 'this cause has no Zcash signing key');
    await new Promise((r) => setTimeout(r, 3100));
    const good = await api('/api/move-payout', { cause: 2, to, signature });
    if (good.status !== 200) throw new Error('refused: ' + good.body.error);
    await until('the new payout on the page', async () => (await api('/api/round')).body.causes[1].chain.payout.toLowerCase() === to.toLowerCase());
    await until('the history line', async () => (await page.locator('#events').textContent()).includes('A well for a village moved its payout address.'));
    await new Promise((r) => setTimeout(r, 3100));
    const again = await api('/api/move-payout', { cause: 2, to, signature });
    if (again.status !== 400) throw new Error('the same signed text worked twice');
  });
  await check('the page had no script error', async () => {
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
  });

  console.log('\nEvery button on six screens');
  const SCREENS = [[360, 740], [390, 844], [412, 915], [768, 1024], [1280, 800], [1920, 1080]];
  for (const [w, h] of SCREENS) {
    await check(`${w} x ${h}: nothing overflows, overlaps or sits too close`, async () => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(BASE);
      await page.waitForSelector('.slip');
      await page.locator('#cause-2').getByRole('button', { name: 'Lock a match' }).click();
      const faults = await page.evaluate(measure);
      await page.screenshot({ path: path.join(OUT, `page-${w}x${h}.png`), fullPage: true });
      await page.locator('#cause-1').getByRole('button', { name: 'Give', exact: true }).click();
      await page.getByRole('button', { name: 'Pay from my own Zcash wallet' }).click();
      faults.push(...(await page.evaluate(measure)).map((f) => 'give sheet: ' + f));
      await page.screenshot({ path: path.join(OUT, `give-${w}x${h}.png`) });
      if (faults.length) throw new Error([...new Set(faults)].join('; '));
    });
  }

  console.log('\nThe end of the round');
  await check('when the round is over, giving stops and the sponsor takes back what no gift unlocked', async () => {
    await provider.send('evm_increaseTime', [40 * 24 * 3600]);
    await provider.send('evm_mine', []);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(BASE);
    const two = page.locator('#cause-2');
    await until('the round to be over on the page', async () => (await two.locator('.state').textContent()).includes('The round is over'), 30);
    if (!(await two.getByRole('button', { name: 'Give', exact: true }).isDisabled())) throw new Error('Give is still open after the round');
    await two.getByRole('button', { name: 'Take back unused match' }).click();
    await until('the take back message', async () => (await two.locator('.result').textContent()).includes('You took back the match that no gift unlocked.'), 40);
    await until('the history line', async () => (await page.locator('#events').textContent()).includes('A sponsor took back 0.005 pZEC that no gift unlocked for A well for a village.'));
    await page.locator('#cause-3').getByRole('button', { name: 'Take back unused match' }).click();
    await until('the plain refusal for a wallet that locked nothing', async () => (await page.locator('#cause-3 .result').textContent()).includes('This wallet locked no match for this cause.'), 30);
  });
} catch (e) {
  results.push({ name: 'the test world started', ok: false, why: e.message });
  console.log('  FAIL  could not run: ' + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopAll();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed. Pictures and logs: e2e/out`);
process.exit(failed.length ? 1 : 0);
