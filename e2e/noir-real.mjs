// A check with the REAL NoirWallet browser extension on the Zcash practice network.
// It gives a hidden practice gift from the wallet, through the Hatful page, and waits until the
// look-only counter has seen it. It is not part of `npm run e2e`, because it needs things that
// are not in this repo:
//   NOIR_EXT_DIR        folder of the unpacked NoirWallet extension
//   NOIR_PROFILE_DIR    a browser profile whose NoirWallet holds practice ZEC and is in Testnet Mode
//   NOIR_PASSWORD_FILE  a JSON file with { "pw": "<the practice wallet's password>" }
//   HATFUL_URL          the running page (default http://localhost:4880)
// Usage: node e2e/noir-real.mjs [cause number] [gift size]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const need = (n) => { if (!process.env[n]) throw new Error(n + ' is not set'); return process.env[n]; };
const EXT = need('NOIR_EXT_DIR');
const PROFILE = need('NOIR_PROFILE_DIR');
const password = JSON.parse(fs.readFileSync(need('NOIR_PASSWORD_FILE'), 'utf8')).pw;
const URL_ = process.env.HATFUL_URL || 'http://localhost:4880';
const cause = Number(process.argv[2] || 2);
const size = process.argv[3] || '0.0005';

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
let code = 1;
try {
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForSelector('.cause');
  const name = (await page.locator(`#cause-${cause} h2`).textContent()).trim();

  const isWallet = (p) => p.url().startsWith('chrome-extension://') && !p.url().endsWith('/index.html') && !p.isClosed();
  async function approve(step) {
    const t0 = Date.now();
    let w = null;
    while (Date.now() - t0 < 20000 && !w) {
      w = ctx.pages().find(isWallet) || null;
      if (!w) await new Promise((r) => setTimeout(r, 300));
    }
    if (!w) return console.log(`${step}: the wallet opened no window`);
    // The wallet's window can close by itself at any moment, so waits here never touch the window.
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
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
    const says = (await w.evaluate(() => document.body.innerText.replace(/\n+/g, ' / ')).catch(() => '(window closed)')).slice(0, 260);
    console.log(`${step}: the wallet says: ${says}`);
    const btn = w.getByRole('button', { name: /^(connect|approve|confirm|allow|send|sign)/i }).last();
    if (await btn.count()) await btn.click().catch(() => {});
    await new Promise((r) => setTimeout(r, 2500));
  }

  await page.locator(`#cause-${cause}`).getByRole('button', { name: 'Give', exact: true }).click();
  await page.locator('#give').getByText(`${size} ZEC`).click();
  const t0 = Date.now();
  await page.locator('#give-noir').click();
  const result = page.locator('#give-result');
  const text = async () => (await result.textContent()) || '';
  // The wallet may ask twice: once to connect this site, once to approve the payment.
  for (let i = 0; i < 4 && !/Payment number|not in this browser|did not/.test(await text()); i++) {
    await approve(i === 0 ? 'first window' : 'next window');
    for (let j = 0; j < 12 && !/Payment number/.test(await text()) && !ctx.pages().some(isWallet); j++) await page.waitForTimeout(1000);
  }
  for (let i = 0; i < 40 && !/Payment number/.test(await text()); i++) await page.waitForTimeout(1000);
  const said = await text();
  const txid = (/Payment number ([0-9a-f]{64})/.exec(said) || [])[1];
  if (!txid) throw new Error('the page did not show a payment number. It said: ' + said.slice(0, 200));
  console.log(`gift of ${size} to "${name}" sent from NoirWallet in ${Math.round((Date.now() - t0) / 1000)} s. Payment number ${txid}`);

  let seen = null;
  for (let i = 0; i < 90 && !seen; i++) {
    const r = await (await fetch(URL_ + '/api/round')).json();
    const c = r.causes.find((x) => x.id === cause);
    if (c.seen.notInBlock.some((g) => g.txid === txid)) seen = 'seen, waiting for a Zcash block';
    else if (c.seen.list.some((g) => g.txid === txid)) seen = 'in a Zcash block';
    else await new Promise((r2) => setTimeout(r2, 1000));
  }
  if (!seen) throw new Error('the look-only counter did not see the gift in 90 s');
  console.log(`the look-only counter has it: ${seen}, after ${Math.round((Date.now() - t0) / 1000)} s`);
  await page.locator('#give').getByRole('button', { name: 'Close' }).click().catch(() => {});
  await page.waitForTimeout(4500);
  fs.mkdirSync('e2e/out', { recursive: true });
  await page.screenshot({ path: 'e2e/out/noir-real.png', fullPage: false });
  code = 0;
} catch (e) {
  console.log('FAILED: ' + e.message);
} finally {
  await ctx.close().catch(() => {});
}
process.exit(code);
