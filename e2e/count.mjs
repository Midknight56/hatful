// The second play-through: real blocks of the Zcash practice network, with two real hidden gifts.
// The keeper counts them with our own counter and posts the counts on a test chain. Then a visitor
// counts the round again in the browser, and finds out when somebody lies.
// Run: npm run e2e
import path from 'node:path';
import { OUT, SCREENS, chainFor, check, errorsOf, measure, play, sameText, start, until } from './world.mjs';
import { emptied, framesOf, real } from './light-server.mjs';

const PORT = 4896;
const LIGHT = 'http://127.0.0.1:4895';
const BASE = `http://localhost:${PORT}`;

play(async (browser) => {
  start('light-server', 'node e2e/light-server.mjs ' + new URL(LIGHT).port);
  const { hat } = await chainFor('recorded', { HATFUL_OPEN_HEIGHT: String(real.from) });
  start('recorded-server', 'node server/server.mjs recorded', { PORT: String(PORT), PASS_SECONDS: '1', ZCASH_LIGHT_SERVER: LIGHT, ZCASH_HOUSE_RPC: '', HATFUL_TEST_ZCASH: '', HATFUL_MIXNET: '', HATFUL_PUBLIC: '' });
  await until('the server', () => fetch(BASE + '/api/round').then((r) => r.ok), 40);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = errorsOf(page, ['Content Security Policy', 'violates the document']);
  await page.goto(BASE);
  await page.waitForSelector('.cause');
  const again = page.locator('#again');
  const ticks = again.locator('.ticks li');
  const count = async () => {
    await again.getByRole('button', { name: 'Count the round in my browser' }).click();
    await until('the count to end', async () => /^(Done\.|Something does not fit|The count stopped)/.test(await again.locator('#again-say').textContent()), 60);
    return again.locator('#again-say').textContent();
  };

  console.log('\nReal blocks');
  await check('the keeper finds the two real gifts with our own counter, and BNB Chain accepts the counts', async () => {
    await until('both counts', async () => (await hat.getCause(1)).gifts === 1n && (await hat.getCause(2)).gifts === 1n, 60);
    for (const want of real.accepted) {
      const on = await hat.getCause(want.cause);
      if (on.giftsRoot !== want.giftsRoot || String(on.peakHeld) !== want.heldZat) throw new Error(`cause ${want.cause} has another count than the BNB practice network accepted`);
    }
    await until('the page to show both gifts', async () => (await page.locator('.chip.on').count()) === 2, 40);
  });
  await check('a visitor counts the round again in the browser, and everything fits', async () => {
    const said = await count();
    if (await ticks.count() !== 3 || await again.locator('.ticks .bad').count()) throw new Error(`${said} ${await again.locator('.ticks').textContent()}`);
    sameText(await ticks.nth(0).textContent(), `Your browser read ${real.to - real.from + 1} Zcash blocks and found 2 gifts.`);
    sameText(await ticks.nth(1).textContent(), 'BNB Chain has accepted the same counts.');
    sameText(await ticks.nth(2).textContent(), 'An independent Zcash server has both payments too.');
    sameText(said, 'Done.');
  });
  await check('the page lists where its questions went', async () => {
    const flows = await page.locator('#flows').textContent();
    sameText(flows, `localhost:${PORT} (this page)`);
    sameText(flows, new URL(LIGHT).host);
  });
  for (const [w, h] of SCREENS) {
    await check(`${w} x ${h}: nothing overflows, overlaps or sits too close`, async () => {
      await page.setViewportSize({ width: w, height: h });
      await again.scrollIntoViewIfNeeded();
      const faults = await page.evaluate(measure);
      await page.screenshot({ path: path.join(OUT, `count-${w}x${h}.png`), fullPage: true });
      if (faults.length) throw new Error([...new Set(faults)].join('; '));
    });
  }

  console.log('\nLies');
  await page.setViewportSize({ width: 1280, height: 900 });
  const giftAt = (await (await fetch(BASE + '/api/round')).json()).causes[1].seen.list[0].height;
  await check('when our own page hides a gift, the visitor sees that BNB Chain has another count', async () => {
    await page.route('**/zcash/blocks/**', async (route) => {
      const res = await route.fetch();
      const [from] = new URL(route.request().url()).pathname.split('/').slice(3).map(Number);
      const body = framesOf(Buffer.from(await res.body())).map((b, i) => (from + i === giftAt ? emptied(b) : b));
      await route.fulfill({ response: res, body: Buffer.concat(body) });
    });
    const said = await count();
    await page.unroute('**/zcash/blocks/**');
    sameText(await again.locator('.ticks .bad').textContent(), 'BNB Chain has another count for A well for a village.');
    sameText(said, 'Do not trust this count.');
  });
  await check('when a gift is not on the independent Zcash server, the visitor sees that too', async () => {
    await fetch(`${LIGHT}/hide/${giftAt}`);
    const said = await count();
    await fetch(`${LIGHT}/hide/`);
    sameText(await again.locator('.ticks .bad').textContent(), 'The independent Zcash server does not know 1 payment.');
    sameText(said, 'Do not trust this count.');
  });
  await check('a key that is not the one on BNB Chain stops the count', async () => {
    await page.route('**/api/round', async (route) => {
      const res = await route.fetch();
      const view = await res.json();
      [view.causes[0].key, view.causes[1].key] = [view.causes[1].key, view.causes[0].key];
      await route.fulfill({ response: res, json: view });
    });
    await page.reload();
    await page.waitForSelector('.cause');
    const said = await count();
    await page.unroute('**/api/round');
    sameText(said, 'The counting key of "Books for a school" is not the one on BNB Chain.');
  });
  await check('the browser itself blocks a direct way out, and the page shows it', async () => {
    await page.reload();
    await page.waitForSelector('.cause');
    const got = await page.evaluate(() => fetch('https://example.com/').then(() => 'it went out', () => 'blocked'));
    if (got !== 'blocked') throw new Error(got);
    await until('the line on the page', async () => (await page.locator('#flows').textContent()).includes('BLOCKED by the browser'));
  });
  await check('the page had no script error', async () => {
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
  });
});
