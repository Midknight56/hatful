// The third play-through: the public page. It runs in Cloudflare's own local program, with the desk
// behind it. The keeper brings its news to the desk and takes the visitors' jobs along.
// Run: npm run e2e
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { root } from '../server/config.mjs';
import { CARD } from '../server/agent.mjs';
import { OUT, asker, chainFor, check, errorsOf, play, sameText, start, stop, until } from './world.mjs';
import { real } from './light-server.mjs';

const LIGHT = 'http://127.0.0.1:4893';
const BASE = 'http://127.0.0.1:4894';
const KEY = randomBytes(24).toString('hex');
const WRANGLER = 'npx --yes wrangler@4.177.0';
// The two local programs find each other through a folder. A new one each time, so an old entry cannot mix in.
const BOOK = path.join(OUT, 'cloudflare-registry');
const quiet = { WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', CI: '1', WRANGLER_REGISTRY_PATH: BOOK };

play(async (browser) => {
  start('public-light-server', 'node e2e/light-server.mjs ' + new URL(LIGHT).port);
  // Everything that Cloudflare would keep is in this folder. Each run begins with nothing.
  for (const folder of [path.join(OUT, 'cloudflare'), BOOK]) fs.rmSync(folder, { recursive: true, force: true });
  const startDesk = () => start('desk', `${WRANGLER} dev -c relay/desk/wrangler.jsonc --port 4892 --inspector-port 0 --persist-to e2e/out/cloudflare/desk --var ASLEEP_SECONDS:6 --show-interactive-dev-session=false`, quiet);
  let desk = startDesk();
  const { cfg, hat } = await chainFor('relayed', { HATFUL_OPEN_HEIGHT: String(real.from) });
  execFileSync('node', ['scripts/build-public.mjs', 'e2e/out/public'], { cwd: root(), stdio: 'ignore', env: { ...process.env, HATFUL_ALSO_ASK: `${cfg.rpc} ${LIGHT}` } });
  const startDoor = () => start('public-page', `${WRANGLER} pages dev ../../e2e/out/public --cwd relay/page --ip 127.0.0.1 --port ${new URL(BASE).port} --inspector-port 0 --persist-to ../../e2e/out/cloudflare/page`
    + ` --do DESK=Desk@hatful-desk -b KEEPER_KEY=${KEY} -b LIGHT_SERVER=${LIGHT} --show-interactive-dev-session=false`, quiet);
  let door = startDoor();
  await until('the public page', () => fetch(BASE + '/api/round').then((r) => r.status === 503), 60);
  fs.writeFileSync(path.join(OUT, 'house-password.txt'), 'test');
  const startKeeper = () => start('public-keeper', 'node server/server.mjs relayed', {
    PORT: '4891', PASS_SECONDS: '1', VISIT_SECONDS: '1', HATFUL_PUBLIC: BASE, HATFUL_PUBLIC_KEY: KEY, HATFUL_TEST_ZCASH: '', HATFUL_MIXNET: '',
    ZCASH_LIGHT_SERVER: LIGHT, ZCASH_HOUSE_RPC: LIGHT, ZCASH_HOUSE_PASSWORD: path.join(OUT, 'house-password.txt'),
  });
  let keeper = startKeeper();
  const api = asker(BASE);
  const notes = () => fetch(LIGHT + '/notes').then((r) => r.json());
  /** Asks for a job and waits for its answer, like the page does. */
  const job = async (kind, args) => {
    const first = await api('/api/' + kind, args);
    if (first.status !== 200) return first;
    return until('the answer of the keeper', async () => { const a = (await api('/api/job/' + first.body.job)).body; return a.done && a; });
  };
  await until('the first news', () => fetch(BASE + '/api/round').then((r) => r.ok), 30);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = errorsOf(page, ['503 (Service Unavailable)']);
  await page.goto(BASE);
  await page.waitForSelector('.cause');
  const card = page.locator('#cause-1');
  const sheet = page.locator('#give');

  console.log('\nThe public page');
  await check('it shows the round that the keeper brought, with the two real gifts', async () => {
    await until('both counts', async () => (await page.locator('.chip.on').count()) === 2, 60);
    if (await page.locator('.cause').count() !== 3) throw new Error('not three causes');
    if (await page.locator('#notice').isVisible()) throw new Error(await page.locator('#notice').textContent());
  });
  await check('a visitor drops a gift, and the house wallet sends it to the right cause with the right note', async () => {
    await card.getByRole('button', { name: 'Give', exact: true }).click();
    await sheet.getByText('0.002 ZEC').click();
    await sheet.getByRole('button', { name: 'Drop a practice gift' }).click();
    const said = await until('the payment number', async () => /Sent\. Payment number ([0-9a-f]{64})/.exec(await sheet.locator('#give-result').textContent()), 40);
    await sheet.getByRole('button', { name: 'Close' }).click();
    const { sent } = await notes();
    const { address } = (await api('/api/round')).body.causes[0];
    if (sent.length !== 1 || sent[0].txid !== said[1] || sent[0].amount !== 0.002 || sent[0].address !== address) throw new Error('the wallet was asked for something else: ' + JSON.stringify(sent));
    if (!/^hatful gift [0-9a-f]{64}$/.test(Buffer.from(sent[0].memo, 'hex').toString())) throw new Error('the note is wrong');
    await until('the slip on the page', async () => (await card.locator('.chip.wait').count()) === 1, 30);
  });
  await check('a match is locked through the public page', async () => {
    await card.getByRole('button', { name: 'Lock a match' }).click();
    await card.locator('.matchways .row').nth(1).getByRole('button', { name: '0.01 pZEC' }).click();
    await until('the locked match on the card', async () => (await card.locator('.match-top').textContent()).includes('0.01 pZEC'), 40);
    if ((await hat.getCause(1)).locked !== 1000000n) throw new Error('BNB Chain has another match');
  });
  await check('a visitor counts the round again in the browser, with blocks from the public page', async () => {
    await page.getByRole('button', { name: 'Count the round in my browser' }).click();
    await until('the count to end', async () => /^(Done\.|Something does not fit|The count stopped)/.test(await page.locator('#again-say').textContent()), 60);
    sameText(await page.locator('#again-say').textContent(), 'Done.');
    if (await page.locator('.ticks .bad').count()) throw new Error(await page.locator('.ticks').textContent());
    sameText(await page.locator('.ticks li').first().textContent(), `Your browser read ${real.to - real.from + 1} Zcash blocks and found 2 gifts.`);
  });
  await check('a payment is asked at the Zcash server once, and kept for the next visitor', async () => {
    const { txid } = (await api('/api/round')).body.causes[0].seen.list[0];
    const get = async () => Buffer.from(await (await fetch(`${BASE}/zcash/payment/${txid}`)).arrayBuffer()).toString('base64');
    const first = await get();
    const before = (await notes()).questions;
    const again = await until('the kept answer', async () => { const at = (await notes()).questions; const got = await get(); return (await notes()).questions === at && got; });
    if (first !== real.payments[txid] || again !== first) throw new Error('that is not the payment');
    if ((await notes()).questions - before > 12) throw new Error('it was asked too often');
  });
  await check('an open page asks for the whole news only when there is something new', async () => {
    const { mark } = (await api('/api/round')).body;
    const { body } = await api('/api/round?have=' + mark);
    if (!body.same || body.causes || !body.updatedAt) throw new Error(JSON.stringify(body).slice(0, 200));
  });

  await check('no answer of the page asks the browser to send reports to anybody', async () => {
    const { from } = (await api('/api/round')).body.zcash;
    for (const p of ['/', '/app.js', '/vendor/none.js', '/api/round', '/api/nothing', `/zcash/blocks/${from}/${from + 1}`]) {
      const { headers } = await fetch(BASE + p);
      if (JSON.parse(headers.get('nel') ?? '{}').max_age !== 0 || JSON.parse(headers.get('report-to') ?? '{}').endpoints?.length !== 0) throw new Error(`${p}: ${headers.get('nel')} ${headers.get('report-to')}`);
    }
  });

  await check("the keeper's card is there for BNB Chain's public list of agents, and it names the right entry", async () => {
    const card = await (await fetch(BASE + CARD)).json();
    const { chainId, agent } = JSON.parse(fs.readFileSync(root('deployments/bscTestnet.json'), 'utf8'));
    if (JSON.stringify(card.registrations) !== JSON.stringify([{ agentId: agent.id, agentRegistry: `eip155:${chainId}:${agent.list}` }])) throw new Error(JSON.stringify(card));
    for (const link of [card.image, ...card.services.map((s) => s.endpoint)]) {
      if (!link.startsWith(agent.page + '/') || !(await fetch(BASE + new URL(link).pathname)).ok) throw new Error('a link of the card leads nowhere: ' + link);
    }
  });

  console.log('\nThe bad paths');
  await check('an invented proof gets no pass, and the visitor hears why', async () => {
    const a = await job('pass', { causeId: 1, holder: '0x00000000000000000000000000000000000000B3', depth: 16, root: '7', mark: '5', points: Array(8).fill('1') });
    if (a.ok !== false) throw new Error(JSON.stringify(a));
    sameText(a.answer.error, 'BNB Chain refused it');
  });
  await check('one address gets ten payout jobs a day, and then a plain no', async () => {
    const asks = await Promise.all(Array.from({ length: 11 }, () => api('/api/payout', { cause: 1, to: 'nobody', signature: '' })));
    const no = asks.filter((a) => a.status !== 200);
    if (no.length !== 1 || no[0].status !== 429) throw new Error(JSON.stringify(asks.map((a) => a.status)));
    sameText(no[0].body.error, 'One address gets 10 of these a day.');
  });
  await check('another website cannot send jobs in the name of its visitors', async () => {
    const r = await fetch(BASE + '/api/match', { method: 'POST', headers: { origin: 'https://example.com' }, body: JSON.stringify({ cause: 1, amount: '0.005' }) });
    if (r.status !== 403) throw new Error('status ' + r.status);
  });
  await check('the door of the keeper opens only with its key', async () => {
    for (const headers of [{}, { authorization: 'Bearer ' }, { authorization: 'Bearer undefined' }, { authorization: 'Bearer ' + KEY.slice(1) }]) {
      const r = await fetch(BASE + '/keeper', { method: 'POST', headers, body: JSON.stringify({ view: { causes: [], events: [], zcash: {} }, answers: [] }) });
      if (r.status !== 403) throw new Error(`status ${r.status} with ${JSON.stringify(headers)}`);
    }
  });
  await check('strange questions get a plain no', async () => {
    const { from, tip } = (await api('/api/round')).body.zcash;
    const stranger = 'ab'.repeat(32);
    for (const [want, p, body] of [[404, '/api/nothing', '{}'], [404, '/api/keeper', '{}'], [404, '/api/constructor', '{}'], [404, '/api/job/1'], [400, '/api/match', 'not json'], [413, '/api/match', 'x'.repeat(4001)],
      [404, `/zcash/blocks/${from - 1}/${from + 3}`], [404, `/zcash/blocks/${tip}/${tip + 1}`], [404, `/zcash/blocks/${from + 5}/${from}`], [404, '/zcash/blocks/1/x'], [404, '/zcash/payment/' + stranger], [404, '/zcash/other/1']]) {
      const r = await fetch(BASE + p, body ? { method: 'POST', body } : undefined);
      if (r.status !== want) throw new Error(`${p}: wanted ${want}, got ${r.status}`);
      await r.arrayBuffer();
    }
  });

  console.log('\nThe keeper sleeps');
  await check('while the keeper sleeps, the desk takes no jobs', async () => {
    stop(keeper);
    const a = await until('the desk to see that the keeper sleeps', async () => { const got = await api('/api/payout', {}); return got.status === 503 && got; }, 20);
    sameText(a.body.error, 'The keeper is asleep now. Please try again later.');
  });
  await check('the page says it in plain words', async () => {
    await page.route('**/api/round**', async (route) => {
      const view = await (await route.fetch()).json();
      await route.fulfill({ json: { ...view, updatedAt: view.updatedAt - 600 } });
    });
    await page.reload();
    await page.waitForSelector('.cause');
    sameText(await page.locator('#notice').textContent(), 'The keeper is asleep. It was here');
    await page.unroute('**/api/round**');
  });
  await check('when the keeper wakes up, the work goes on', async () => {
    keeper = startKeeper();
    const a = await until('a new match', async () => { const got = await job('match', { cause: 3, amount: '0.005' }); return got.ok && got; }, 40);
    if (!/^0x[0-9a-f]{64}$/.test(a.answer.tx)) throw new Error(JSON.stringify(a));
  });
  await check('the page had no script error', async () => {
    if (pageErrors.length) throw new Error([...new Set(pageErrors)].join(' | '));
  });
  await check('when Cloudflare starts the desk again, it still has the news and knows who asked today', async () => {
    await page.close();
    [keeper, desk, door].forEach(stop);
    fs.rmSync(BOOK, { recursive: true, force: true });
    desk = startDesk();
    door = startDoor();
    await until('the news', async () => (await api('/api/round')).body.causes?.length === 3, 50);
    keeper = startKeeper();
    await until('the limit of the day', async () => (await api('/api/gift', { cause: 2, size: '0.0005' })).status === 429, 30);
  });
});
