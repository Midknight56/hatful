// Checks with the REAL NoirWallet browser extension on the Zcash practice network. They are not
// part of `npm run e2e`, because they need things that are not in this repo:
//   NOIR_EXT_DIR        folder of the unpacked NoirWallet extension
//   NOIR_PROFILE_DIR    a browser profile whose NoirWallet holds practice ZEC and is in Testnet Mode
//   NOIR_PASSWORD_FILE  a JSON file with { "pw": "<the practice wallet's password>" }
//   HATFUL_URL          the running page (default http://localhost:4880)
// Usage:
//   node e2e/noir-real.mjs gift [cause number] [gift size]     a hidden gift from the wallet, through the page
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
  const says = (await w.evaluate(() => document.body.innerText.replace(/\n+/g, ' / ')).catch(() => '(window closed)')).slice(0, 300);
  console.log(`${step}: the wallet says: ${says}`);
  const btn = w.getByRole('button', { name: /^(connect|approve|confirm|allow|send|sign)/i }).last();
  if (await btn.count().catch(() => 0)) await btn.click().catch(() => {});
  await pause(2500);
}

/** Keep answering wallet windows until the page shows what we wait for. Returns the page's words. */
async function untilPageSays(result, done) {
  const text = async () => (await result.textContent()) || '';
  for (let i = 0; i < 5 && !done.test(await text()); i++) {
    await approve(`wallet window ${i + 1}`);
    for (let j = 0; j < 12 && !done.test(await text()) && !ctx.pages().some(isWallet); j++) await pause(1000);
  }
  for (let i = 0; i < 40 && !done.test(await text()); i++) await pause(1000);
  return text();
}

let code = 1;
try {
  const page = await ctx.newPage();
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
    for (let i = 0; i < 90 && !seen; i++) {
      const c = (await (await fetch(URL_ + '/api/round')).json()).causes.find((x) => x.id === cause);
      if (c.seen.notInBlock.some((g) => g.txid === txid)) seen = 'seen, waiting for a Zcash block';
      else if (c.seen.list.some((g) => g.txid === txid)) seen = 'in a Zcash block';
      else await pause(1000);
    }
    if (!seen) throw new Error('the look only counter did not see the gift in 90 s');
    console.log(`the look only counter has it: ${seen}, after ${seconds()} s`);
    await page.locator('#give').getByRole('button', { name: 'Close' }).click().catch(() => {});
    await pause(4500);
    await page.screenshot({ path: 'e2e/out/noir-real-gift.png' });
  } else if (mode === 'payout') {
    const cause = Number(a1 || 1);
    const to = a2 || '0x00000000000000000000000000000000000000B2';
    const before = (await (await fetch(URL_ + '/api/round')).json()).causes.find((x) => x.id === cause).chain.payout;
    await page.locator('#payout-cause').selectOption(String(cause));
    await page.locator('#payout-to').fill(to);
    await page.locator('#payout').getByRole('button', { name: 'Sign with NoirWallet' }).click();
    const said = await untilPageSays(page.locator('#payout-result'), /BNB Chain accepted|refused|not in this browser|did not sign/);
    if (!said.includes('BNB Chain accepted the signature')) throw new Error('the page said: ' + said.slice(0, 240));
    const after = (await (await fetch(URL_ + '/api/round')).json()).causes.find((x) => x.id === cause).chain.payout;
    if (after.toLowerCase() !== to.toLowerCase()) throw new Error(`payout is ${after}, wanted ${to}`);
    console.log(`the contract accepted the real wallet's signature in ${seconds()} s. Payout moved from ${before} to ${after}`);
    await page.locator('#check').scrollIntoViewIfNeeded();
    await pause(4500);
    await page.screenshot({ path: 'e2e/out/noir-real-payout.png' });
  } else if (mode === 'chain-payout') {
    // The same check on a real network. The text comes from the contract there, the real wallet
    // signs it, and any key with fee coins carries the signed text to the chain.
    const netName = a1 || 'bscTestnet';
    const to = a2;
    const { loadRound, networkOf, roles } = await import('../server/config.mjs');
    const { ethers } = await import('ethers');
    const cfg = networkOf(netName);
    const { chain, hatfulAbi } = loadRound(netName);
    const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
    const hat = new ethers.Contract(chain.hatful, hatfulAbi, provider);
    const before = (await hat.getCause(1)).payout;
    const text = await hat.payoutMessage(1, to);
    let sig = null;
    page.evaluate(async (line) => (await import('/vendor/wallet.js')).signText(line, 'testnet'), text)
      .then((r) => { sig = r; }, (e) => { sig = { error: e.message }; });
    for (let i = 0; i < 6 && !sig; i++) {
      await approve(`wallet window ${i + 1}`);
      for (let j = 0; j < 10 && !sig && !ctx.pages().some(isWallet); j++) await pause(1000);
    }
    for (let i = 0; i < 30 && !sig; i++) await pause(1000);
    if (!sig || sig.error) throw new Error('the wallet gave no signature: ' + (sig ? sig.error : 'no answer'));
    const signature = sig.signature.startsWith('0x') ? sig.signature : '0x' + sig.signature;
    const carrier = roles(netName, provider).organizer;
    const gas = await hat.connect(carrier).setPayoutWithZcashSignature.estimateGas(1, to, signature);
    console.log(`the chain would accept this signature (free dry run, ${gas} gas)`);
    const receipt = await (await hat.connect(carrier).setPayoutWithZcashSignature(1, to, signature)).wait();
    const after = (await hat.getCause(1)).payout;
    console.log(`on ${netName}: the contract accepted the real wallet's signature in ${seconds()} s. Transaction ${receipt.hash}`);
    console.log(`payout moved from ${before} to ${after}`);
    provider.destroy();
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
