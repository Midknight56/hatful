// Makes the routing report: where every call of Hatful goes, with proof.
//   docs/ROUTING-REPORT.md     for people
//   docs/routing-report.json   the numbers behind it
// Three programs make calls, and the report checks each one:
//   the keeper        its own record of every call since the round began (data/<network>/flows.json),
//                     and the same kinds of calls again now, through the mixnet and direct
//   the visitor       a hidden browser opens the page and does what a visitor does. The browser's
//                     own network log then tells which hosts it really reached
//   the house wallet  `scripts/zcash/nym-proxy-check.sh` runs inside Linux and writes docs/zcash-link-check.json
// It needs no key. It sends one old transaction again, which the chain already has.
// Usage: node scripts/routing-report.mjs [bscTestnet] [address of the page]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';
import { loadEnv } from '../server/env.mjs';
import { loadRound, networkOf, root } from '../server/config.mjs';
import { LIGHT_SERVERS, LightServer } from '../count/zcash.mjs';

const RUNS = Number(process.env.REPORT_RUNS || 3);
const ECHO = 'https://api.ipify.org';
// What Chrome asks by itself on every page with a form. No page can start it or stop it.
const BROWSERS_OWN = { 'content-autofill.googleapis.com': "Chrome's own helper for form fields. The browser asks it, not the page" };
const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);
// The mixnet loses an answer now and then. Then the question is asked again, and the report says how often.
let lost = 0;
const patient = async (fn) => {
  for (let left = 3; ; left--) {
    try { return await fn(); } catch (e) { if (!left) throw e; lost += 1; }
    await new Promise((r) => setTimeout(r, 2000)); // a busy server gets a moment
  }
};
const timed = async (fn) => {
  let ms;
  await patient(async () => { const t = performance.now(); await fn(); ms = Math.round(performance.now() - t); });
  return ms;
};
const addressFrom = (send) => patient(async () => {
  const text = (await (await send(ECHO, { signal: AbortSignal.timeout(45000) })).text()).trim();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(text)) throw new Error('the echo service gave no address');
  return text;
});
const chainAsk = (url, method, params) => async (send) => {
  const res = await send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const answer = await res.json();
  if (answer.result === undefined && !/known|nonce/i.test(answer.error?.message ?? '')) throw new Error(`${method}: ${answer.error?.message}`);
};

if (process.argv[2] === '--visitor') await visitor(process.argv[3], JSON.parse(process.argv[4]));
else await report(process.argv[2] || 'bscTestnet', process.argv[3]);

// ---- the visitor's browser. It runs in its own process and prints one line of JSON. ----
async function visitor(address, { rpc, board, tip }) {
  const { openBrowser } = await import('../e2e/world.mjs');
  const netLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-')), 'net.json');
  const browser = await openBrowser([`--log-net-log=${netLog}`]);
  const page = await browser.newPage();
  await page.goto(address);
  await page.locator('#causes article').first().waitFor({ timeout: 30000 });
  // Every visitor's browser loads the same files a moment after the page. From then on no file may be asked for.
  const loaded = () => performance.getEntriesByType('resource').some((e) => e.name.endsWith('.zkey') && e.responseEnd);
  await page.waitForFunction(loaded, null, { timeout: 60000 });
  const quietFrom = Date.now();
  // What a visitor does: open the sheet to give, ask about one gift, and count the round again.
  const press = (name) => page.getByRole('button', { name, exact: true }).first().click();
  await press('Give');
  await press('Close');
  const t0 = Date.now();
  await press('Ask BNB Chain');
  await page.waitForFunction(() => /says:|Not in|Not asked/.test(document.querySelector('.check')?.textContent), null, { timeout: 100000 });
  const firstAnswerMs = Date.now() - t0;
  await page.locator('#again-go').click();
  await page.waitForFunction(() => /^Done|stopped|does not fit/.test(document.querySelector('#again-say').textContent), null, { timeout: 100000 });
  const quietTo = Date.now();
  const out = await page.evaluate(async ({ echo, rpc, board, tip, runs }) => {
    const door = await import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.endsWith('/private.js')));
    const said = document.querySelector('#again-say').textContent;
    const asked = door.asked.map(({ host, mixnet, ms, bytes }) => ({ host, mixnet, ms, bytes }));
    const { ms: tunnelReadyMs } = await door.openTunnel();
    const send = await door.wayTo(echo);
    const patient = async (fn) => { for (let left = 3; ; left--) try { return await fn(); } catch (e) { if (!left) throw e; } };
    const seen = await patient(async () => (await (await send(echo)).text()).trim());
    const job = [location.origin + '/api/job/none', {}];
    const timesOf = async (by, [url, init]) => {
      const list = [];
      for (let i = 0; i < runs; i++) {
        list.push(await patient(async () => {
          const t = performance.now();
          await (await by(url, init)).arrayBuffer();
          return Math.round(performance.now() - t);
        }));
      }
      return list;
    };
    const times = { board: await timesOf(send, board), tip: await timesOf(send, [tip[0], { ...tip[1], body: new Uint8Array(tip[1].body) }]), job: await timesOf(send, job) };
    const direct = { job: await timesOf((...a) => fetch(...a), job) };
    // The control: a direct call from the page. The browser must refuse it.
    const refusedBy = await new Promise((done) => {
      addEventListener('securitypolicyviolation', (e) => done(e.effectiveDirective), { once: true });
      fetch(echo).then(() => done(null), () => {});
      setTimeout(() => done('nothing'), 4000);
    });
    return { said, tunnelReadyMs, asked, seen, times, direct, refusedBy };
  }, { echo: ECHO, board, tip, runs: RUNS });
  // The same questions without the mixnet, from an empty page that has no such rules.
  const bare = await browser.newContext().then((c) => c.newPage());
  for (const [name, question] of Object.entries({ board, tip })) {
    out.direct[name] = await bare.evaluate(async ({ question: [url, init], runs }) => {
      const times = [];
      for (let i = 0; i < runs; i++) {
        const t = performance.now();
        await fetch(url, { ...init, body: typeof init.body === 'string' ? init.body : new Uint8Array(init.body) }).then((r) => r.arrayBuffer());
        times.push(Math.round(performance.now() - t));
      }
      return times;
    }, { question, runs: RUNS }).catch(() => []);
  }
  const own = new URL(address).host;
  await browser.close();
  // The browser's own log: every host that it opened a connection to while it was on our page.
  const log = JSON.parse(fs.readFileSync(netLog, 'utf8'));
  const { URL_REQUEST_START_JOB: START, HTTP_TRANSACTION_SEND_REQUEST: SENT } = log.constants.logEventTypes;
  const wentOut = new Set(log.events.filter((e) => e.type === SENT).map((e) => e.source.id)); // the others came from the browser's own store
  const [hosts, gateways, emptyPage, ownNews, ownFiles] = [{}, {}, {}, {}, []];
  for (const e of log.events) {
    if (e.type !== START || !/^(https?|wss?):/.test(e.params?.url ?? '')) continue;
    const { host, protocol, pathname } = new URL(e.params.url);
    if (protocol !== 'wss:' && !wentOut.has(e.source.id)) continue;
    const list = String(e.params.initiator).startsWith('null') ? emptyPage : protocol === 'wss:' ? gateways : hosts;
    list[host] = (list[host] ?? 0) + 1;
    // What our own host could see while the visitor did private things.
    const at = Number(e.time) + Number(log.constants.timeTickOffset);
    if (host !== own || at < quietFrom || at > quietTo) continue;
    const kind = /^\/api\/round$/.test(pathname) ? 'the news' : /^\/zcash\//.test(pathname) ? 'the public block list and the payments in the count' : null;
    if (kind) ownNews[kind] = (ownNews[kind] ?? 0) + 1;
    else ownFiles.push(pathname);
  }
  fs.rmSync(path.dirname(netLog), { recursive: true });
  console.log(JSON.stringify({ ...out, firstAnswerMs, own, hosts, gateways, emptyPage, ownNews, ownFiles }));
}

async function report(net, address) {
  loadEnv();
  const cfg = networkOf(net);
  if (/127\.0\.0\.1|localhost/.test(cfg.rpc)) throw new Error('the mixnet cannot reach a chain on this computer. Use bscTestnet.');
  address ||= process.env.HATFUL_PUBLIC || 'http://localhost:4880';
  const { chain, zcash, abis } = loadRound(net);
  const lightServer = process.env.ZCASH_LIGHT_SERVER || LIGHT_SERVERS[zcash.network];
  const face = new ethers.Interface(abis.hatful);
  const board = { to: chain.hatful, data: face.encodeFunctionData('board') };
  setTimeout(() => { console.error('gave up after 5 minutes'); process.exit(2); }, 300000).unref();

  // The visitor's part runs beside this one.
  const asJson = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const newest = (await (await fetch(address + '/api/round')).json()).events[0]; // the last thing that happened on BNB Chain
  let tipQuestion; // the light server's own form of "how high is the chain", as our counter asks it
  await new LightServer({ url: lightServer, fetch: async (url, { method, headers, body }) => { tipQuestion = [url, { method, headers, body: [...body] }]; throw new Error('only written down'); } }).tip().catch(() => {});
  const tell = JSON.stringify({ rpc: cfg.rpc, tip: tipQuestion, board: [cfg.rpc, asJson({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [board, 'latest'] })] });
  const visitorPart = new Promise((done, fail) => {
    const kid = spawn(process.execPath, [process.argv[1], '--visitor', address, tell], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let [text, trouble] = ['', ''];
    kid.stdout.on('data', (d) => { text += d; });
    kid.stderr.on('data', (d) => { trouble += d; });
    kid.on('close', (code) => (code === 0 ? done(JSON.parse(text)) : fail(new Error('the visitor part failed: ' + trouble.slice(0, 600)))));
  });
  visitorPart.catch(() => {});

  // ---- the keeper's kinds of calls, through the mixnet ----
  const { startMixnet } = await import('../server/mixnet.mjs');
  const mixnet = await startMixnet();
  console.log(`tunnel ready after ${mixnet.setupMs} ms`);
  const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true }); // it uses the mixnet now
  const sent = ethers.Transaction.from(await patient(() => provider.getTransaction(newest.tx)));
  if (sent.hash !== newest.tx) throw new Error('the old transaction could not be put together again');
  const light = (use) => (send) => use(new LightServer({ url: lightServer, fetch: send }));
  const tip = await patient(() => new LightServer({ url: lightServer, fetch: mixnet.mixFetch }).tip());
  const known = fs.existsSync(root(`data/${net}/notes.json`)) ? JSON.parse(fs.readFileSync(root(`data/${net}/notes.json`), 'utf8')).notes.find((n) => n.gift) : null;
  const flows = [
    { what: 'BNB Chain: read the round contract', ask: chainAsk(cfg.rpc, 'eth_call', [board, 'latest']) },
    { what: 'BNB Chain: read what happened in the round', ask: chainAsk(cfg.rpc, 'eth_getLogs', [{ address: chain.hatful, fromBlock: ethers.toQuantity(newest.block - 900), toBlock: ethers.toQuantity(newest.block) }]) },
    { what: 'BNB Chain: send a signed transaction (one that the chain already has)', ask: chainAsk(cfg.rpc, 'eth_sendRawTransaction', [sent.serialized]) },
    { what: 'Zcash: ask for the newest block', ask: light((s) => s.tip()) },
    { what: 'Zcash: read 20 blocks', ask: light((s) => s.blocks(tip - 19, tip)) },
    ...(known ? [{ what: 'Zcash: read one payment to a cause', ask: light((s) => s.transaction(known.txid)) }] : []),
  ];
  const times = async (send) => {
    for (const f of flows) {
      const list = [];
      for (let i = 0; i < RUNS; i++) list.push(await timed(() => f.ask(send)));
      f[send === mixnet.mixFetch ? 'mixnet' : 'direct'] = list;
    }
  };
  await times(mixnet.mixFetch);
  const keeperSeen = await addressFrom(mixnet.mixFetch);
  const around = mixnet.bypasses(); // taken before anything is direct on purpose

  // ---- the control: one direct call on purpose. The watch must see it. ----
  mixnet.setPhase('control');
  const chainHost = new URL(cfg.rpc).hostname;
  await patient(() => flows[0].ask(globalThis.fetch));
  const caught = mixnet.connections.some((c) => c.phase === 'control' && c.host === chainHost);

  // ---- the same calls direct, to compare ----
  mixnet.setPhase('baseline');
  await times(globalThis.fetch);
  const real = await addressFrom(globalThis.fetch); // it is compared, and never written down
  const seenBy = await visitorPart;

  const kept = root(`data/${net}/flows.json`);
  const record = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : null;
  const life = record?.about === chain.hatful ? record : null;
  const linkFile = root('docs/zcash-link-check.json');
  const link = fs.existsSync(linkFile) ? JSON.parse(fs.readFileSync(linkFile, 'utf8')) : null;

  const tunnel = {};
  for (const c of mixnet.connections.filter((x) => x.phase === 'setup')) {
    const name = /nymtech|nym\.com/.test(c.host) ? `${c.host}:${c.port}` : `the entry gateway (port ${c.port})`;
    tunnel[name] = (tunnel[name] ?? 0) + 1;
  }
  const others = Object.keys(seenBy.hosts).filter((h) => h !== seenBy.own && !/(^|\.)nymtech\.net$/.test(h));
  const data = {
    made: new Date().toISOString(), network: net, round: chain.hatful, node: process.version, runs: RUNS, askedAgain: lost, page: address,
    keeper: {
      tunnelReadyMs: mixnet.setupMs, tunnel, around: around.map((c) => `${c.host}:${c.port}`), controlCaught: caught,
      echo: { mixnet: keeperSeen, differs: keeperSeen !== real }, flows: flows.map(({ what, mixnet: m, direct }) => ({ what, mixnet: m, direct })),
    },
    life: life && {
      since: life.since, until: life.until, starts: life.starts.length, around: life.around,
      flows: Object.values(life.flows).map((f) => ({ host: f.host, kind: f.kind, calls: f.calls, failed: f.failed, bytes: f.bytes, medianMs: median(f.ms) })),
    },
    visitor: {
      said: seenBy.said, tunnelReadyMs: seenBy.tunnelReadyMs, firstAnswerMs: seenBy.firstAnswerMs, asked: seenBy.asked, refusedBy: seenBy.refusedBy,
      hosts: seenBy.hosts, gateways: seenBy.gateways, emptyPage: seenBy.emptyPage, reachedDirect: others.filter((h) => !BROWSERS_OWN[h]),
      ownNews: seenBy.ownNews, ownFiles: seenBy.ownFiles, echo: { mixnet: seenBy.seen, differs: seenBy.seen !== real },
      flows: [['BNB Chain: read the round contract', 'board'], ['Zcash: ask for the newest block', 'tip'], ['The page: ask for the answer to a job', 'job']]
        .map(([what, key]) => ({ what, mixnet: seenBy.times[key], direct: seenBy.direct[key] })),
    },
    houseWallet: link,
  };
  data.checks = {
    'The keeper made no connection around the mixnet': around.length === 0 && !life?.around.length,
    'The watch sees a direct call that is made on purpose': caught,
    'An echo service sees another address for the keeper': data.keeper.echo.differs,
    'An echo service sees another address for the visitor': data.visitor.echo.differs,
    "The browser refuses a direct call from the page": seenBy.refusedBy === 'connect-src',
    'The page reached no other host directly, by the browser\'s own network log': data.visitor.reachedDirect.length === 0
      && Object.keys(seenBy.emptyPage).every((h) => [cfg.rpc, lightServer].some((url) => new URL(url).host === h)),
    'While the visitor did private things, the page asked its own host for no file': seenBy.ownFiles.length === 0,
    ...(link ? { 'The house wallet reaches Zcash through the mixnet, and not at all without it': link.addressDiffers === 'yes' && link.failsClosedWithoutProxy === 'yes' } : {}),
  };
  const good = Object.values(data.checks).every(Boolean);
  fs.writeFileSync(root('docs/routing-report.json'), JSON.stringify(data, null, 1) + '\n');
  fs.writeFileSync(root('docs/ROUTING-REPORT.md'), inWords(data, cfg, lightServer, good));
  for (const [what, ok] of Object.entries(data.checks)) console.log(`${ok ? 'pass' : 'FAIL'}  ${what}`);
  console.log(`docs/ROUTING-REPORT.md: ${good ? 'PASS' : 'FAIL'}`);
  await mixnet.stop();
  process.exit(good ? 0 : 1);
}

// ---- the report in words ----
function inWords(d, cfg, lightServer, good) {
  const [chainHost, zcashHost, own] = [cfg.rpc, lightServer, d.page].map((url) => new URL(url).host);
  const code = (text) => '`' + text + '`'; // host names stand as code, so nobody reads them as words
  const table = (head, rows) => ['', `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`), ''];
  const MEANS = {
    eth_call: 'read the contracts', eth_blockNumber: 'ask for the newest block', eth_getLogs: 'read what happened in the round',
    eth_sendRawTransaction: 'send a transaction: post a count, make it final, give a pass', eth_getTransactionReceipt: 'wait for a transaction',
    eth_getTransactionCount: 'number the next transaction', eth_estimateGas: 'work out the fee', eth_getBlockByNumber: 'read a block',
    eth_getTransactionByHash: 'look for a transaction', eth_chainId: 'ask which chain it is', eth_gasPrice: 'ask for the fee price', eth_maxPriorityFeePerGas: 'ask for the fee price',
    GetLatestBlock: 'ask for the newest Zcash block', GetBlockRange: 'read the new Zcash blocks', GetTransaction: 'read one payment to a cause',
    '/keeper': 'bring the news to the public page and take its jobs',
  };
  const life = d.life;
  const total = life?.flows.reduce((n, f) => n + f.calls, 0) ?? 0;
  const failed = life?.flows.reduce((n, f) => n + f.failed, 0) ?? 0;
  const when = (t) => t.slice(0, 16).replace('T', ' ') + ' UTC';
  const n = (x) => x.toLocaleString('en');
  const sec = (ms) => `${(ms / 1000).toFixed(1)} seconds`;
  const blocks = d.keeper.flows.find((f) => f.what.includes('20 blocks'));
  const hidden = '203.0.113.7 (a stand in: the real address is never written down)';
  const ways = d.visitor.asked.filter((q) => q.mixnet);
  return [
    `# Routing report`,
    '',
    `Who asks is as private as what is asked. This report shows where each call of Hatful goes on ${cfg.label}, and proves it from the outside.`,
    '',
    `Made on ${when(d.made)} by \`node scripts/routing-report.mjs ${d.network}\`. [The numbers behind it](routing-report.json).`,
    '',
    '## In short',
    ...table(['Check', 'Result'], Object.entries(d.checks).map(([k, v]) => [k, v ? 'PASS' : 'FAIL'])),
    ...(life ? [`The keeper has kept a record of every call since the round began: **${n(total)} calls through the Nym mixnet, ${life.around.length} around it.**`, ''] : []),
    '## 1. Every flow and its route',
    '',
    'Three programs make calls. **Mixnet** means through Nym. **Clearnet** means direct. Part 6 explains each clearnet exception.',
    ...table(['Who asks', 'What', 'Where', 'Route', 'What the other side could learn without the mixnet'], [
      ['Keeper', 'Read the round, post counts, make them final, give passes', code(chainHost), 'mixnet', 'Which network address runs the count, and which person it belongs to'],
      ['Keeper', 'Read every new block, and each payment to a cause', code(zcashHost), 'mixnet', 'Which hidden payments belong to a cause. The question alone gives it away'],
      ['Keeper', 'Bring the news to the public page, take its jobs', code(own), 'mixnet', 'Where the keeper runs'],
      ["Visitor's browser", 'Is my gift counted? What has BNB Chain accepted?', code(chainHost), 'mixnet', 'That this person asks about this gift'],
      ["Visitor's browser", 'Is this payment really on Zcash?', code(zcashHost), 'mixnet', 'The same, on the Zcash side'],
      ["Visitor's browser", 'Drop a practice gift, lock a match, move a payout, send the proof for a pass', code(own), 'mixnet', 'Which network address is behind this gift, this match or this pass'],
      ['House wallet', 'Read blocks and send practice gifts', code(d.houseWallet?.lightServer ?? 'its Zcash server'), 'mixnet', 'Which network address sent a gift'],
      ["Visitor's browser", 'Load the page and its files, its news and the public block list', code(own), '**clearnet**', 'Only that somebody opened the page. See part 6'],
      ['Keeper and browser', "The tunnel's own two connections", '`validator.nymtech.net` and an entry gateway', '**clearnet**', 'Only that somebody uses Nym. See part 6'],
    ]),
    ...(life ? [
      "## 2. The keeper's own record",
      '',
      `From ${when(life.since)} to ${when(life.until)}, over ${life.starts} ${life.starts === 1 ? 'start' : 'starts'} of the program. ${failed ? `${n(failed)} of ${n(total)} calls failed and were asked again.` : 'No call failed.'}`,
      ...table(['Host', 'Call', 'What for', 'Calls', 'Middle time'], life.flows.sort((a, b) => b.calls - a.calls).map((f) => [code(f.host), code(f.kind), MEANS[f.kind] ?? '', n(f.calls), f.medianMs === null ? '' : `${n(f.medianMs)} ms`])),
      `Connections around the mixnet in all that time: **${life.around.length ? life.around.join(', ') : '0'}**.`,
      '',
    ] : []),
    `## 3. The address, seen from outside`,
    '',
    `An echo service (${ECHO}) tells each caller which network address it sees.`,
    ...table(['Who asks', 'Through the mixnet', 'Direct'], [
      ['Keeper', d.keeper.echo.mixnet, hidden],
      ["Visitor's browser", d.visitor.echo.mixnet, hidden],
      ...(d.houseWallet ? [['House wallet (its proxy)', d.houseWallet.echoThroughMixnet, hidden]] : []),
    ]),
    `Result: ${d.keeper.echo.differs && d.visitor.echo.differs ? 'PASS. The echo service never saw our own address.' : 'FAIL'}`,
    '',
    '## 4. The bypass check',
    '',
    '**The keeper finds a bypass and stops.** Node.js reports every new connection of the program (the channel `net.client.socket`). After the tunnel is up, a connection to any other host is a bypass. The keeper looks for one before each pass. After one bypass it posts nothing more.',
    ...table(['Connection of this check', 'Number'], [
      ...Object.entries(d.keeper.tunnel).map(([h, c]) => [`${h.startsWith('the') ? h : code(h)}, the tunnel itself`, c]),
      ['Any other host while the keeper did its work', d.keeper.around.length],
      ['Control: one direct call on purpose', d.keeper.controlCaught ? 'found' : 'NOT found'],
    ]),
    '**The browser cannot make a bypass.** The rules of the page (`content-security-policy`) allow connections to the page itself and to the mixnet only. The browser enforces them, not our code.',
    ...table(['What the browser reached, by its own network log', 'Requests'], [
      [`${code(own)}, the page itself`, d.visitor.hosts[own] ?? 0],
      ...Object.entries(d.visitor.hosts).filter(([h]) => /nymtech\.net$/.test(h)).map(([h, c]) => [`${code(h)}, the list of mixnet nodes`, c]),
      ['A Nym entry gateway, the tunnel itself', Object.values(d.visitor.gateways).reduce((a, b) => a + b, 0)],
      ...Object.entries(d.visitor.hosts).filter(([h]) => BROWSERS_OWN[h]).map(([h, c]) => [`${code(h)}. ${BROWSERS_OWN[h]}`, c]),
      [code(chainHost), d.visitor.hosts[chainHost] ?? 0],
      [code(zcashHost), d.visitor.hosts[zcashHost] ?? 0],
      ['Control: one direct call from the page, on purpose', d.visitor.refusedBy === 'connect-src' ? 'refused by the browser' : 'NOT refused'],
    ]),
    `In the same visit the page asked ${ways.length} private ${ways.length === 1 ? 'question' : 'questions'} through the mixnet (${[...new Set(ways.map((q) => code(q.host)))].join(', ')}). It opened the sheet to give, asked about one gift, and counted the whole round again. The direct comparison in part 5 came from an empty page, so it is not in this list.`,
    '',
    '**This check found a side door, and we shut it.** On 25 Dec 2026 the log showed 2 direct calls to `a.nel.cloudflare.com`. Cloudflare adds a line to every answer of a page it hosts. The line asks the browser to report each call that fails. No line of our code made those calls, and the rules of the page cannot stop them. Now every answer of the page carries its own line that switches the reports off, Cloudflare leaves that line alone, and a test checks it (`e2e/public.mjs`).',
    '',
    `**Our own host learns nothing from the timing of files.** The browser of every visitor loads the same files a moment after the page: the mixnet program, the counter and the proof maker. While this visitor did the private things, the page asked its own host for ${Object.entries(d.visitor.ownNews).map(([k, c]) => `${k} (${c} times)`).join(' and ')}, and for ${d.visitor.ownFiles.length ? d.visitor.ownFiles.length + ' files. That must be 0' : 'no file'}. After a job the page waits for its next usual look at the news, so a direct question never follows a private one in the same second.`,
    '',
    ...(d.houseWallet ? [
      "**The house wallet fails closed.** It is a wallet server in its own right, so it goes through Nym's SOCKS proxy client. With a proxy address where nothing listens, it does not start to talk directly: " + (d.houseWallet.failsClosedWithoutProxy === 'yes' ? 'it stops.' : 'IT DID.') + ` Checked on ${d.houseWallet.date} with \`scripts/zcash/nym-proxy-check.sh\`.`,
      '',
    ] : []),
    `## 5. Latency`,
    '',
    `The middle of ${d.runs} runs, in the same minute, from the same computer.${d.askedAgain ? ` The mixnet lost ${d.askedAgain} ${d.askedAgain === 1 ? 'answer' : 'answers'} in this check, and each was asked again.` : ''}`,
    ...table(['Flow', 'Mixnet', 'Direct'], [
      ...d.keeper.flows.map((f) => [`Keeper. ${f.what}`, `${n(median(f.mixnet))} ms`, `${n(median(f.direct))} ms`]),
      ...d.visitor.flows.map((f) => [`Visitor's browser. ${f.what}`, `${n(median(f.mixnet))} ms`, f.direct.length ? `${n(median(f.direct))} ms` : 'not measured']),
      ...(d.houseWallet ? [['House wallet. Zcash: ask for the newest block (with its start)', `${n(d.houseWallet.throughMixnetMs)} ms`, `${n(d.houseWallet.directMs)} ms`]] : []),
    ]),
    `The tunnel opens once for each start: ${n(d.keeper.tunnelReadyMs)} ms for the keeper, ${n(d.visitor.tunnelReadyMs)} ms in the browser.`,
    '',
    `Nobody waits for the keeper: it counts beside a Zcash chain that makes a block about every 25 seconds. A visitor's first private answer came ${sec(d.visitor.firstAnswerMs)} after the press, because the tunnel and the connection inside it open first. On a computer the page begins with both when the mouse moves over a cause, and on a phone when the sheet to give opens. So most of that time passes while the visitor reads. After that an answer takes about ${sec(median(d.visitor.flows[0].mixnet))}.`,
    '',
    '**All questions to one server share one connection.** A new connection inside the mixnet took 5 to 11 seconds, and several at once slowed each other. An open one answered in about 0.6 seconds. So the page puts its questions to one server in a line, and opens a second connection only when more than 8 wait (`count/lanes.mjs`).',
    '',
    '**The name of a server is looked up inside the tunnel too.** The library asks Quad9 first, and Quad9 refused 3 of 4 questions that came out of the mixnet. That cost up to 8 seconds each time. With Cloudflare\'s resolver first, a new name took 2.6 to 3.7 seconds, and not 10.5 to 12.1 (three runs each, 25 Dec 2026).',
    '',
    '**Cover traffic is a choice, and we made it twice.** An open tunnel sends messages with nothing in them, so nobody can see when a real one goes out. We measured four settings at the same time, on 25 Dec 2026:',
    ...table(['Setting', 'Data a minute with no question', 'Middle time of an answer', 'Used by'], [
      ['All cover traffic', '13.7 MB', '674 ms', "**the visitor's browser**. A visitor asks at a moment of their own, and that moment must stay hidden. The page closes the tunnel after two quiet minutes"],
      ['Without the steady stream', '1.3 MB', '593 ms', '**the keeper** and the house wallet. They ask by the clock, day and night, so their moments say nothing'],
      ['Without the loop messages', '9.1 MB', '723 ms', 'nobody'],
      ['No cover traffic', '0.02 MB', '569 ms', 'nobody'],
    ]),
    '',
    '## 6. The clearnet exceptions, and why',
    ...table(['Flow', 'Why it is clearnet'], [
      ["The tunnel's own connections", 'The client must reach the mixnet first. The gateway sees who connects, not what is asked or where it goes.'],
      ['The page, its files, its news and the public block list', `Every visitor loads the same files at the same point, and the list holds every block of the round. So loading it says nothing about any gift. It is also the one big load: ${blocks ? `${sec(median(blocks.mixnet))} for 20 blocks through the mixnet, ${sec(median(blocks.direct))} direct (part 5), and a round has thousands of blocks` : 'a round has thousands of blocks'}.`],
      ["The giver's own wallet", 'NoirWallet or any other Zcash wallet sends the gift by itself. Our page never sees that traffic, so it cannot route it. A giver can send it through NymVPN or Tor.'],
      ["The house wallet server on the keeper's own computer", 'The call never leaves that computer.'],
      ['The comparison in parts 3 and 5, and the controls in part 4', 'Direct on purpose, after the work, to compare.'],
    ]),
    '## 7. Limits of these checks',
    '',
    '- The keeper check sees new connections. It does not see UDP, and not a tunnel connection that is used again.',
    "- The browser check reads the browser's own log. A browser extension could still talk by itself.",
    '- The mixnet hides who asks. It does not hide a transaction that is on BNB Chain: that is public by design.',
    '- Our own host sees a job come out of the mixnet, and it sees who loads the page. When only one person is on the page, it can guess by time whose job that is. More visitors at once make the guess worse.',
    '',
    `Overall: **${good ? 'PASS' : 'FAIL'}**`,
    '',
  ].join('\n');
}
