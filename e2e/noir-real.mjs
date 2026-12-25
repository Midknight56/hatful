// Checks with the REAL NoirWallet browser extension on the Zcash practice network. They are not
// part of `npm run e2e`, because they need things that are not in this repo:
//   NOIR_EXT_DIR        folder of the unpacked NoirWallet extension
//   NOIR_PROFILE_DIR    a browser profile whose NoirWallet holds practice ZEC and is in Testnet Mode
//   NOIR_PASSWORD_FILE  a JSON file with { "pw": "<the practice wallet's password>" }
//   HATFUL_URL          the running page (default http://localhost:4880)
// Usage:
//   node e2e/noir-real.mjs gift [cause number] [gift size]     a hidden gift from the wallet, through the page
//   node e2e/noir-real.mjs pass [cause number] [0x address]    the giver's pass for that gift, when it is counted
//   node e2e/noir-real.mjs payout [cause number] [0x address]  the cause moves its payout by signing in the wallet
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { loadEnv } from '../server/env.mjs';

loadEnv();
const need = (n) => { if (!process.env[n]) throw new Error(n + ' is not set'); return process.env[n]; };
const EXT = need('NOIR_EXT_DIR');
const PROFILE = need('NOIR_PROFILE_DIR');
const password = JSON.parse(fs.readFileSync(need('NOIR_PASSWORD_FILE'), 'utf8')).pw;
const URL_ = process.env.HATFUL_URL || 'http://localhost:4880';
const [mode = 'gift', a1, a2] = process.argv.slice(2);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  for (const d of fs.readdirSync(base).filter((n) => n.startsWith('chromium-')).sort().reverse()) {
    const exe = path.join(base, d, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error('no Chromium found. Set CHROME_PATH');
}

// The new headless mode can run extensions and opens no window.
const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: findBrowser(),
  viewport: { width: 1280, height: 900 },
  args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--mute-audio', '--no-first-run', '--no-default-browser-check'],
});

const isWallet = (p) => p.url().startsWith('chrome-extension://') && !p.url().endsWith('/index.html') && !p.isClosed();

/** Answer one window of the wallet: type the password if it asks, then press its yes button. */
async function approve(step) {
  const t0 = Date.now();
  let w = null;
  while (Date.now() - t0 < 20000 && !w) {
    w = ctx.pages().find(isWallet) || null;
    if (!w) await pause(300);
  }
  if (!w) return console.log(`${step}: the wallet opened no window`);
  // The wallet's window can close by itself at any moment, so waits here never touch the window.
  w.setDefaultTimeout(8000);
  await w.waitForLoadState('domcontentloaded').catch(() => {});
  await pause(1500);
  if (w.isClosed()) return console.log(`${step}: the wallet closed its window by itself`);
  const pw = w.locator('input[type=password]').first();
  if (await pw.count().catch(() => 0)) {
    await pw.fill(password).catch(() => {});
    await w.keyboard.press('Enter').catch(() => {});
    await pause(4000);
  }
  if (w.isClosed()) return console.log(`${step}: the wallet took the password and closed its window`);
  const says = await w.evaluate(() => document.body.innerText.replace(/\n+/g, ' / ')).catch(() => '(window closed)');
  console.log(`${step}: the wallet says: ${says.length > 420 ? says.slice(0, 160) + ' ... ' + says.slice(-240) : says}`);
  const btn = w.getByRole('button', { name: /^(connect|approve|confirm|allow|send|sign)/i }).last();
  if (await btn.count().catch(() => 0)) {
    // A wallet that was closed for days reads the new blocks first. Its button waits until then.
    for (let i = 0; i < 90 && !w.isClosed() && !(await btn.isEnabled().catch(() => false)); i++) await pause(1000);
    await btn.click().catch((e) => console.log(`${step}: the button did not take the click: ${e.message.split('\n')[0]}`));
  }
  await pause(2500);
}

/** Keep answering wallet windows until the page shows what we wait for. Returns the page's words. */
async function untilPageSays(result, done) {
  const text = async () => (await result.textContent()) || '';
  for (let i = 0; i < 5 && !done.test(await text()); i++) {
    await approve(`wallet window ${i + 1}`);
    for (let j = 0; j < 12 && !done.test(await text()) && !ctx.pages().some(isWallet); j++) await pause(1000);
  }
  for (let i = 0; i < 90 && !done.test(await text()); i++) await pause(1000);
  return text();
}

const round = async () => (await fetch(URL_ + '/api/round')).json();
let code = 1;
try {
  const page = await ctx.newPage();
  page.on('crash', () => console.log('the page itself crashed'));
  page.setDefaultTimeout(15000);
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForSelector('.cause');
  fs.mkdirSync('e2e/out', { recursive: true });
  const t0 = Date.now();
  const seconds = () => Math.round((Date.now() - t0) / 1000);

  if (mode === 'gift') {
    const cause = Number(a1 || 2);
    const size = a2 || '0.0005';
    const name = (await page.locator(`#cause-${cause} h2`).textContent()).trim();
    await page.locator(`#cause-${cause}`).getByRole('button', { name: 'Give', exact: true }).click();
    await page.locator('#give').getByText(`${size} ZEC`).click();
    await page.locator('#give-noir').click();
    const said = await untilPageSays(page.locator('#give-result'), /Payment number|not in this browser/);
    const txid = (/Payment number ([0-9a-f]{64})/.exec(said) || [])[1];
    if (!txid) throw new Error('the page did not show a payment number. It said: ' + said.slice(0, 200));
    console.log(`gift of ${size} to "${name}" sent from NoirWallet in ${seconds()} s. Payment number ${txid}`);
    let seen = null;
    for (let i = 0; i < 200 && !seen; i++) {
      const c = (await round()).causes.find((x) => x.id === cause);
      seen = c.seen.list.find((g) => g.txid === txid);
      if (!seen) await pause(3000);
    }
    if (!seen) throw new Error('the gift was in no Zcash block after 10 minutes');
    if (!/^hatful gift [0-9a-f]{64}$/.test(seen.note)) throw new Error('the note of the gift is: ' + seen.note);
    console.log(`the keeper counted it in Zcash block ${seen.height}, after ${seconds()} s`);
    await page.locator('#give').getByRole('button', { name: 'Close' }).click().catch(() => {});
    await pause(4500);
    await page.screenshot({ path: 'e2e/out/noir-real-gift.png' });
  } else if (mode === 'pass') {
    // The secret of the gift is in this browser profile, from the run before.
    const cause = Number(a1 || 2);
    const to = a2 || '0x00000000000000000000000000000000000000B2';
    const name = (await page.locator(`#cause-${cause} h2`).textContent()).trim();
    const row = page.locator('#pass-list li').filter({ hasText: name }).filter({ has: page.getByRole('button', { name: "Get my giver's pass" }) }).first();
    await row.waitFor({ timeout: 300000 }); // until the count with this gift is final on BNB Chain
    console.log(`the page says: ${(await row.textContent()).replace(/\s+/g, ' ').slice(0, 160)}`);
    await row.getByRole('textbox').fill(to);
    await row.getByRole('button', { name: "Get my giver's pass" }).click();
    const done = page.locator('#pass-list li').filter({ hasText: to });
    await done.waitFor({ timeout: 180000 });
    console.log(`after ${seconds()} s: ${(await done.first().textContent()).replace(/\s+/g, ' ').slice(0, 200)}`);
    await page.locator('#passes').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'e2e/out/noir-real-pass.png' });
  } else if (mode === 'payout') {
    const cause = Number(a1 || 1);
    const to = a2 || '0x00000000000000000000000000000000000000B2';
    const before = (await round()).causes.find((x) => x.id === cause).chain.payout;
    await page.locator('#payout-cause').selectOption(String(cause));
    await page.locator('#payout-to').fill(to);
    await page.locator('#payout').getByRole('button', { name: 'Sign with NoirWallet' }).click();
    const said = await untilPageSays(page.locator('#payout-result'), /BNB Chain accepted|refused|not in this browser|did not sign/);
    if (!said.includes('BNB Chain accepted the signature')) throw new Error('the page said: ' + said.slice(0, 240));
    const after = (await round()).causes.find((x) => x.id === cause).chain.payout;
    if (after.toLowerCase() !== to.toLowerCase()) throw new Error(`payout is ${after}, wanted ${to}`);
    console.log(`the contract accepted the real wallet's signature in ${seconds()} s. Payout moved from ${before} to ${after}`);
    await page.locator('#payout').scrollIntoViewIfNeeded();
    await pause(4500);
    await page.screenshot({ path: 'e2e/out/noir-real-payout.png' });
  } else {
    throw new Error('unknown mode: ' + mode);
  }
  code = 0;
} catch (e) {
  console.log('FAILED: ' + e.message);
} finally {
  await ctx.close().catch(() => {});
}
process.exit(code);
