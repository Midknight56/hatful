// The automated play-through. It starts its own test chain, its own server (with an invented Zcash
// network) and a hidden browser. Then it uses the page like a visitor does:
//   the happy path, the bad paths, a cheater, and a measure of every button on six screen sizes.
// Run: npm run e2e. The second play-through, e2e/count.mjs, uses real Zcash blocks.
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { OUT, SCREENS, asker, chainFor, check, errorsOf, measure, play, sameText, start, until } from './world.mjs';

const PORT = 4899;
const BASE = `http://localhost:${PORT}`;

play(async (browser) => {
  const { cfg, provider, hat, pass } = await chainFor('test');
  start('server', 'node server/server.mjs test', {
    HATFUL_TEST_ZCASH: '1', HATFUL_TEST_BLOCK_SECONDS: '2', PORT: String(PORT), PASS_SECONDS: '1', HATFUL_MIXNET: '',
    HATFUL_PUBLIC: 'https://hatful.example', HATFUL_PUBLIC_KEY: 'a test key', // a test must send nothing there
  });
  await until('the server', () => fetch(BASE + '/api/round').then((r) => r.ok), 40);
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
  const pageErrors = errorsOf(page);
  await page.goto(BASE);
  await page.waitForSelector('.cause');
  const card = page.locator('#cause-1');
  const sheet = page.locator('#give');
  const api = asker(BASE);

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
  await check('the sheet follows the gift until it is counted', async () => {
    await until('the word that it is counted', async () => (await sheet.locator('#give-result').textContent()).includes('Your gift is counted on BNB Chain, and the match for it is paid'), 40);
  });
  await sheet.getByRole('button', { name: 'Close' }).click();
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
  await check('the giver gets a pass, and BNB Chain does not learn which gift it was for', async () => {
    const holder = ethers.getAddress('0x' + 'b2'.repeat(20));
    const row = page.locator('#pass-list li').first();
    await until('the pass to be ready', async () => (await row.textContent()).includes('Counted. Your proof hides you among 1 giver of this cause.'));
    await row.getByRole('textbox').fill('0x1234');
    await row.getByRole('button', { name: "Get my giver's pass" }).click();
    sameText(await row.locator('.result').textContent(), 'That is not a BNB Chain address.');
    await row.getByRole('button', { name: 'I have no address' }).click();
    if (!ethers.isAddress(await row.getByRole('textbox').inputValue())) throw new Error('no address was made up');
    await row.getByRole('textbox').fill(holder);
    await row.getByRole('button', { name: "Get my giver's pass" }).click();
    await until('the pass', async () => (await row.textContent()).includes(`This address holds a giver's pass: ${holder}`), 60);
    if (!(await pass.hasPass(1, holder)) || (await pass.balanceOf(holder)) !== 1n) throw new Error('BNB Chain gave no pass');
    const gift = (await api('/api/round')).body.causes[0].seen.list[0];
    const secret = await page.evaluate(() => JSON.parse(localStorage.getItem('hatful-passes'))[0].secret);
    const all = JSON.stringify((await provider.getLogs({ address: pass.target, fromBlock: 0 })).map((l) => l.data + l.topics.join('')));
    for (const [what, value] of [['the secret', secret.slice(2)], ['the payment number', gift.txid], ['the number in the note', gift.note.slice(12)]]) {
      if (all.includes(value)) throw new Error(`the pass on BNB Chain shows ${what}`);
    }
    await until('the history line', async () => (await page.locator('#events').textContent()).includes("Someone proved a gift to Books for a school and got a giver's pass."));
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
    const link = await until('the wallet link', async () => (await sheet.locator('#give-link').getAttribute('href')).startsWith('zcash:') && sheet.locator('#give-link').getAttribute('href'));
    sameText(link, `zcash:${addr}?amount=0.002&memo=`);
    const words = Buffer.from(link.split('memo=')[1], 'base64').toString();
    if (!/^hatful gift [0-9a-f]{64}$/.test(words)) throw new Error('the note in the link is wrong: ' + words);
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
    const a = await api('/api/gift', { cause: 1, size: '0.123' });
    if (a.status !== 400) throw new Error('status ' + a.status);
    sameText(a.body.error, 'pick one of the gift sizes');
  });
  await check('a note with other words is refused, so nobody can write through the house wallet', async () => {
    const a = await api('/api/gift', { cause: 1, size: '0.001', note: 'buy my coin' });
    if (a.status !== 400) throw new Error('status ' + a.status);
    sameText(a.body.error, 'that note is not in the right form');
  });
  await check('an invented proof gets no pass', async () => {
    const root = BigInt((await hat.getCause(1)).passRoot);
    const a = await api('/api/pass', { causeId: 1, holder: '0x00000000000000000000000000000000000000B3', depth: 16, root: String(root), mark: '5', points: Array(8).fill('1') });
    if (a.status !== 400) throw new Error('status ' + a.status);
    if (await pass.hasPass(1, '0x00000000000000000000000000000000000000B3')) throw new Error('it got a pass');
  });
  await check('a cause that does not exist is refused', async () => {
    const a = await api('/api/match', { cause: 99, amount: '0.005' });
    if (a.status !== 404) throw new Error('status ' + a.status);
  });
  await check('a question the server does not know gets a plain no', async () => {
    const a = await api('/api/nothing');
    if (a.status !== 404) throw new Error('status ' + a.status);
  });
  await check('a cheater posts a count that is far too high and gets nothing for it', async () => {
    const cheater = ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', '', "m/44'/60'/0'/0/9").connect(provider);
    await api('/api/match', { cause: 3, amount: '0.02' });
    await until('the match for cause 3', async () => (await hat.getCause(3)).locked === 2000000n);
    const tip = (await api('/api/round')).body.zcash.tip;
    const lie = { height: tip, heldZat: 500000000n, gifts: 50, root: ethers.ZeroHash, passRoot: ethers.ZeroHash };
    await (await hat.connect(cheater).postCount(3, lie, { value: await hat.bond() })).wait();
    await until('the counters to throw the count out', async () => (await page.locator('#events').textContent()).includes('The counters threw out a wrong count'), 40);
    const c = await hat.getCause(3);
    if (c.paid !== 0n) throw new Error('the cheater unlocked ' + c.paid);
    if ((await hat.bondOwed(cheater.address)) !== 0n) throw new Error('the cheater kept the bond');
  });
  await check('a cause moves its payout with a text signed the way a Zcash wallet signs, and BNB Chain checks it', async () => {
    const key = new ethers.SigningKey('0x' + '11'.repeat(31) + '42');
    const to = '0x00000000000000000000000000000000000000A1';
    const text = await hat.payoutMessage(2, to);
    const pre = Buffer.from('Zcash Signed Message:\n');
    const msg = Buffer.from(text, 'utf8');
    const digest = ethers.sha256(ethers.sha256(Buffer.concat([Buffer.from([pre.length]), pre, Buffer.from([msg.length]), msg])));
    const s = key.sign(digest);
    const signature = ethers.concat([new Uint8Array([31 + s.yParity]), s.r, s.s]);
    const forged = ethers.concat([new Uint8Array([31 + s.yParity]), s.s, s.r]);
    const bad = await api('/api/payout', { cause: 2, to, signature: forged });
    if (bad.status !== 400) throw new Error('a forged signature got status ' + bad.status);
    const wrongCause = await api('/api/payout', { cause: 1, to, signature });
    if (wrongCause.status !== 400) throw new Error('a cause with no key got status ' + wrongCause.status);
    sameText(wrongCause.body.error, 'this cause has no Zcash signing key');
    const good = await api('/api/payout', { cause: 2, to, signature });
    if (good.status !== 200) throw new Error('refused: ' + good.body.error);
    await until('the new payout on the page', async () => (await api('/api/round')).body.causes[1].chain.payout.toLowerCase() === to.toLowerCase());
    await until('the history line', async () => (await page.locator('#events').textContent()).includes('A well for a village moved its payout address.'));
    const again = await api('/api/payout', { cause: 2, to, signature });
    if (again.status !== 400) throw new Error('the same signed text worked twice');
  });
  await check('the page had no script error', async () => {
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
  });

  console.log('\nEvery button on six screens');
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
  await check('a test round never goes to a real public page, even when its address is set', async () => {
    const log = fs.readFileSync(path.join(OUT, 'server.log'), 'utf8');
    sameText(log, 'a test round stays on this computer');
    if (log.includes('public page:')) throw new Error('the server tried to reach the public page');
  });
});
