// What the automated play-throughs share: a test chain, a server, a hidden browser, a list of checks.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ethers } from 'ethers';
import { networkOf, root } from '../server/config.mjs';

export const OUT = root('e2e/out');
fs.mkdirSync(OUT, { recursive: true });

// ---- programs that run beside the test ----
const kids = [];
export function start(name, command, env = {}) {
  const log = fs.createWriteStream(path.join(OUT, name + '.log'));
  const child = spawn(command, { cwd: root(), env: { ...process.env, ...env }, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  kids.push(child);
  return child;
}
export function stop(child) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
  } catch { /* already gone */ }
}

export async function until(what, test, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try { last = await test(); if (last) return last; } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`waited ${seconds} s for: ${what} (last: ${String(last).slice(0, 160)})`);
}

/** Starts a test chain for one of the test networks and puts a fresh round on it. */
export async function chainFor(net, env = {}) {
  const cfg = networkOf(net);
  start(net + '-chain', 'npx hardhat node --hostname 127.0.0.1 --port ' + new URL(cfg.rpc).port);
  const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
  await until('the test chain', () => provider.getBlockNumber().then(() => true), 60);
  execFileSync('node', ['scripts/deploy.mjs', net], { cwd: root(), stdio: 'ignore', env: { ...process.env, ...env } });
  const deployed = JSON.parse(fs.readFileSync(root(`deployments/${net}.json`), 'utf8'));
  const contract = (name, at, signer = provider) => new ethers.Contract(at, JSON.parse(fs.readFileSync(root(`artifacts/contracts/${name}.sol/${name}.json`), 'utf8')).abi, signer);
  return { cfg, provider, deployed, hat: contract('Hatful', deployed.hatful), pass: contract('GiverPass', deployed.pass) };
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
export function openBrowser(more = []) {
  const exe = findBrowser();
  return chromium.launch({ headless: true, args: ['--mute-audio', ...more], ...(exe ? { executablePath: exe } : { channel: 'chrome' }) });
}

/** The errors of a page, but not the ones that a check asks for itself (`fine`). */
export function errorsOf(page, fine = []) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !fine.some((f) => m.text().includes(f))) errors.push(m.text()); });
  return errors;
}

export const asker = (base) => async (p, body) => {
  const r = await fetch(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return { status: r.status, body: await r.json() };
};

// ---- the list of checks ----
const results = [];
export async function check(name, fn) {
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
export const sameText = (got, want) => { if (!String(got).includes(want)) throw new Error(`wanted "${want}", got "${String(got).slice(0, 200)}"`); };

/** Runs the whole play-through, stops everything it started, and says how it went. */
export async function play(story) {
  let browser;
  try {
    browser = await openBrowser();
    await story(browser);
  } catch (e) {
    results.push({ name: 'the test world started', ok: false, why: e.message });
    console.log('  FAIL  could not run: ' + e.message);
  } finally {
    await browser?.close().catch(() => {});
    kids.forEach(stop);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed. Pictures and logs: e2e/out`);
  process.exit(failed.length ? 1 : 0);
}

export const SCREENS = [[360, 740], [390, 844], [412, 915], [768, 1024], [1280, 800], [1920, 1080]];

// Runs inside the page. Returns a list of layout faults in plain words.
export function measure() {
  const faults = [];
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) faults.push(`the page is wider than the screen (${document.documentElement.scrollWidth} > ${vw})`);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility(); }; // what is folded away has a place, and is not visible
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
  for (const e of document.querySelectorAll('[hidden]')) if (getComputedStyle(e).display !== 'none') faults.push(`${label(e)} is marked hidden and still shows`);
  // Text in a column that is only a few letters wide.
  for (const e of scope.querySelectorAll('span, p, li, dd, dt, b, u, code, a, label')) {
    const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    const r = e.getBoundingClientRect();
    if (text.length > 7 && r.width > 0 && r.width < 48 && r.height > 4 * parseFloat(getComputedStyle(e).fontSize)) faults.push(`${label(e)} is squeezed into a column of ${Math.round(r.width)} px`);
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
