// The Hatful page. It asks the server for the state of the round and draws it.
// Everything is drawn with text nodes, so nothing that comes from a network is run as code.
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

/** Amount in ZEC as text, from zatoshi (1 ZEC = 100,000,000 zatoshi). */
function zec(zat) {
  const v = BigInt(zat);
  const frac = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return (v / 100000000n).toString() + (frac ? '.' + frac : '');
}
const short = (hex, n = 6) => (hex.length > 2 * n + 2 ? hex.slice(0, n + 2) + '…' + hex.slice(-n) : hex);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let round = null;
const open = { match: new Set(), checks: new Map(), says: new Map(), busy: new Set() };

async function ask(path, body, send = fetch) {
  const res = await send(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'the server could not answer'), { answered: true });
  return data;
}

const JOBS = {
  gift: 'The house wallet builds a hidden payment…',
  match: 'The house sponsor locks the match on BNB Chain. This takes about half a minute…',
  payout: 'BNB Chain checks the signature…',
  pass: 'The proof is ready. BNB Chain checks it…',
};

/**
 * Asks the house for a job: a practice gift, a match, a payout move or a pass. The question goes out
 * through the mixnet, so this page's own host cannot tie the job to a visitor. On the public page the
 * keeper picks the job up and brings the answer back, so the page waits for it.
 *
 * After a job the page does not ask for its news at once. It waits for its next usual time, because
 * a direct question in the same second would tell its host who was behind the job.
 */
async function job(kind, args, say) {
  const { wayTo } = await privately();
  const send = await wayTo(location.origin, say);
  say(JOBS[kind]);
  // From here on, only the server's own word can tell that nothing was done.
  const first = await ask(`${location.origin}/api/${kind}`, args, send).catch((e) => { throw Object.assign(e, { unsure: !e.answered }); });
  if (!first.job) return first;
  for (const end = Date.now() + 120000; Date.now() < end;) {
    await new Promise((done) => setTimeout(done, 2000));
    const now = await ask(`${location.origin}/api/job/${first.job}`, undefined, send).catch(() => ({}));
    if (now.done && now.ok) return now.answer;
    if (now.done) throw new Error(now.answer.error);
  }
  throw Object.assign(new Error('The keeper did not answer in two minutes. It may be asleep.'), { unsure: true });
}

/** Match money in ZEC, from units of the match token. */
const match = (units) => zec(BigInt(units) / BigInt(round.rules.unitsPerZat));

function txLink(hash) {
  const text = short(hash);
  return round.chain.explorer ? el('a', { href: `${round.chain.explorer}/tx/${hash}`, rel: 'noopener', target: '_blank', text }) : el('code', { text });
}

const NS = 'http://www.w3.org/2000/svg';
/** The small drawing of a cause: a symbol in index.html. A cause without its own gets the hat. */
function emblem(c) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'emblem');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#art-${['books', 'well', 'cat'].includes(c.art) ? c.art : 'hat'}`);
  svg.append(use);
  return svg;
}

/** The card in the hat of the big picture shows the round's own numbers. */
function drawHat() {
  const gifts = round.causes.reduce((n, c) => n + c.seen.gifts, 0);
  const words = `${plural(gifts, 'gift', 'gifts')}, 0 names`;
  if ($('#art-count').textContent === words) return;
  $('#art-count').textContent = words;
  $('#art-tally').replaceChildren(...Array.from({ length: Math.min(gifts, 10) }, (_, i) => {
    const five = Math.floor(i / 5) * 48;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', i % 5 < 4 ? `M${five + (i % 5) * 9} 0v20` : `M${five - 6} 17l39 -14`);
    p.setAttribute('stroke', i % 5 < 4 ? '#1B2433' : '#C8962E');
    return p;
  }));
}

// ---- tally marks: four strokes and a brass bar across them ----
function tally(n) {
  const box = el('div', { class: 'tally', 'aria-label': plural(n, 'gift', 'gifts') });
  if (n === 0) return box.append(el('span', { class: 'none', text: 'No gift yet' })), box;
  const shown = Math.min(n, 40);
  for (let done = 0; done < shown; done += 5) {
    const k = Math.min(5, shown - done);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 46 30');
    svg.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < Math.min(k, 4); i++) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', `M${6 + i * 10} 3v24`);
      p.setAttribute('stroke', '#1B2433'); p.setAttribute('stroke-width', '4'); p.setAttribute('stroke-linecap', 'round');
      svg.append(p);
    }
    if (k === 5) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', 'M1 24L44 6');
      p.setAttribute('stroke', '#C8962E'); p.setAttribute('stroke-width', '4'); p.setAttribute('stroke-linecap', 'round');
      svg.append(p);
    }
    box.append(svg);
  }
  if (n > shown) box.append(el('span', { class: 'none', text: `and ${n - shown} more` }));
  return box;
}

function stateLine(c, now) {
  const w = c.chain.post;
  if (c.seen.waiting.length) return `${plural(c.seen.waiting.length, 'gift', 'gifts')} sent. Waiting for the next Zcash block.`;
  if (w && w.status === 'waiting') {
    const left = Math.max(0, w.finalAfter - now);
    return left ? `A new count is on BNB Chain. Anyone can challenge it for ${left} more seconds.` : 'A new count is on BNB Chain. It becomes final now.';
  }
  if (w && w.status === 'challenged') return 'Someone challenged the count. The counters settle it now.';
  if (c.seen.gifts > 0 && c.seen.root === c.chain.giftsRoot) return 'Every gift here is counted on BNB Chain.';
  if (c.seen.gifts > 0) return 'New gifts are in a block. The count goes to BNB Chain next.';
  return 'Be the first to give.';
}

function slip(c, g, waiting) {
  const id = `${c.id}:${g.txid}:${g.index ?? ''}`;
  const amount = waiting ? String(g.amount) : zec(g.zat);
  const chip = waiting ? el('span', { class: 'chip wait', text: 'sent' })
    : g.height <= c.chain.lastHeight ? el('span', { class: 'chip on', text: 'counted on BNB Chain' }) : el('span', { class: 'chip', text: 'in a Zcash block' });
  const line = el('li', { class: 'slip' },
    el('span', { class: 'amt', text: `${amount} ZEC` }), chip,
    el('span', { class: 'from' }, 'From: ', el('u', { title: 'Nobody can see who gave' })),
    waiting ? null : el('button', { class: 'linkish', type: 'button', text: 'Ask BNB Chain', onclick: () => checkGift(c, g, id) }),
  );
  const said = open.checks.get(id);
  if (said) line.append(el('span', { class: 'check', text: said }));
  return line;
}

async function checkGift(c, g, id) {
  const say = (text) => { open.checks.set(id, text); draw(); };
  say('One moment…');
  try {
    const { isCounted } = await privately();
    const yes = await isCounted(round, c, g, say);
    say(yes ? `BNB Chain says: this gift is in the accepted count. Payment ${short(g.txid, 8)}.`
      : 'Not in an accepted count yet. Try again after the next count.');
  } catch (e) {
    say(`Not asked: ${e.shortMessage || e.message}`);
  }
}

function causeCard(c, now) {
  const locked = BigInt(c.chain.locked);
  const paid = BigInt(c.chain.paid);
  const pct = locked === 0n ? 0 : Number((paid * 1000n) / locked) / 10;
  const stamped = c.seen.gifts > 0 && c.seen.root === c.chain.giftsRoot;
  const slips = [
    ...c.seen.waiting.map((g) => slip(c, g, true)),
    ...c.seen.list.slice().reverse().slice(0, 4).map((g) => slip(c, g, false)),
  ];
  const over = Boolean(round.rules) && round.chainTime > round.rules.postDeadline && !c.chain.post;
  const matchOpen = open.match.has(c.id) && !over;
  const sizeRow = (onPick) => el('div', { class: 'row three' }, round.house.matchSizes.map((size) =>
    el('button', { class: 'btn small brass', type: 'button', text: `${size} pZEC`, disabled: open.busy.has(c.id), onclick: () => onPick(size) })));
  return el('article', { class: 'cause', id: `cause-${c.id}` },
    el('div', { class: 'head' }, emblem(c), el('h2', { text: c.name })),
    el('div', { class: 'count' },
      el('div', { class: 'fig' }, el('b', { text: zec(c.seen.heldZat) }), el('span', { text: 'ZEC given' })),
      el('div', { class: 'fig' }, el('b', { text: String(c.seen.gifts) }), el('span', { text: c.seen.gifts === 1 ? 'gift' : 'gifts' })),
      el('div', { class: 'fig' }, el('b', { text: '0' }), el('span', { text: 'names' })),
    ),
    el('div', { class: 'tallies' }, tally(c.seen.gifts),
      stamped ? el('div', { class: 'stamp', 'aria-label': 'Counted, not named' }, 'COUNTED,', el('br'), 'NOT NAMED') : null),
    el('div', { class: 'match' },
      el('div', { class: 'match-top' }, el('span', { text: 'Match locked on BNB Chain' }), el('span', { text: `${match(locked)} pZEC` })),
      el('div', { class: 'bar', role: 'img', 'aria-label': `${pct} percent of the match is unlocked` }, el('i', { style: `width:${pct}%` })),
      el('div', { class: 'match-nums' }, el('span', {}, el('b', { text: match(paid) }), ' paid to the cause'), el('span', {}, el('b', { text: match(locked - paid) }), ' still locked')),
    ),
    el('p', { class: 'state', text: over ? 'The round is over for this cause.' : stateLine(c, now) }),
    el('div', { class: 'row two' },
      el('button', { class: 'btn felt', type: 'button', text: 'Give', disabled: over, onclick: () => openGive(c) }),
      el('button', { class: 'btn line', type: 'button', text: 'Lock a match', disabled: over, 'aria-expanded': String(matchOpen), onclick: () => { matchOpen ? open.match.delete(c.id) : open.match.add(c.id); draw(); } }),
    ),
    over && locked > paid ? el('div', { class: 'row' },
      el('button', { class: 'btn brass', type: 'button', text: 'Take back unused match', disabled: open.busy.has(c.id), onclick: () => takeBackMatch(c) })) : null,
    matchOpen ? el('div', { class: 'matchways' },
      el('p', { class: 'hint', text: 'From my own BNB Chain wallet:' }), sizeRow((size) => lockFromWallet(c, size)),
      el('p', { class: 'hint', text: 'Or let the house sponsor lock it:' }), sizeRow((size) => lockMatch(c, size))) : null,
    open.says.has(c.id) ? el('p', { class: 'result', role: 'status', text: open.says.get(c.id) }) : null,
    slips.length ? el('ul', { class: 'slips', 'aria-label': 'The newest gift slips' }, slips) : null,
  );
}

// Runs one job for a cause card, shows its progress on the card, and never runs two at once.
async function onCard(c, work) {
  if (open.busy.has(c.id)) return;
  open.busy.add(c.id);
  const say = (text) => { open.says.set(c.id, text); draw(); };
  try {
    await work(say);
  } catch (e) {
    say(e.reason || e.shortMessage || e.message || 'That did not work.');
  }
  open.busy.delete(c.id);
  draw();
}

const lockMatch = (c, amount) => onCard(c, async (say) => {
  await job('match', { cause: c.id, amount }, say);
  open.match.delete(c.id);
  say(`The house sponsor locked ${amount} pZEC.`);
});

const lockFromWallet = (c, amount) => onCard(c, async (say) => {
  say('Looking for your BNB Chain wallet…');
  const { lockMatchFromWallet } = await import('./vendor/chain.js');
  const units = BigInt(Math.round(Number(amount) * 1e8)) * BigInt(round.rules.unitsPerZat);
  const a = await lockMatchFromWallet({ chain: round.chain, hatful: round.hatful, token: round.token, causeId: c.id, units, say });
  open.match.delete(c.id);
  say(`You locked ${amount} pZEC from your wallet. Transaction ${short(a.tx)}.`);
});

const takeBackMatch = (c) => onCard(c, async (say) => {
  say('Looking for your BNB Chain wallet…');
  const { takeBack } = await import('./vendor/chain.js');
  const a = await takeBack({ chain: round.chain, hatful: round.hatful, causeId: c.id });
  say(`You took back the match that no gift unlocked. Transaction ${short(a.tx)}.`);
});

const EVENT_TEXT = {
  CauseAdded: (a) => `The organizer added the cause "${a.name}".`,
  MatchLocked: (a, n) => `A sponsor locked ${match(a.amount)} pZEC of match for ${n(a.causeId)}.`,
  CountPosted: (a, n, wrong) => `${wrong ? 'A wrong count' : 'A count'} was posted for ${n(a.causeId)}: ${plural(Number(a.tally.gifts), 'gift', 'gifts')}, ${zec(a.tally.heldZat)} ZEC, at Zcash block ${a.tally.height}.`,
  CountChallenged: () => 'A count was challenged.',
  CountFinal: (a, n) => `The count for ${n(a.causeId)} became final.`,
  CountRejected: () => 'The counters threw out a wrong count. Its poster lost the bond.',
  CountVoid: () => 'A challenged count was dropped.',
  MatchPaid: (a, n) => `${match(a.amount)} pZEC of match was paid to ${n(a.causeId)}.`,
  Refunded: (a, n) => `A sponsor took back ${match(a.amount)} pZEC that no gift unlocked for ${n(a.causeId)}.`,
  PayoutChanged: (a, n) => `${n(a.causeId)} moved its payout address.`,
  PassGiven: (a, n) => `Someone proved a gift to ${n(a.causeId)} and got a giver's pass. Nobody knows which gift.`,
};

function draw() {
  if (!round) return;
  const now = Math.floor(Date.now() / 1000);
  drawHat();
  $('#causes').replaceChildren(...round.causes.map((c) => causeCard(c, now)));

  const nameOf = (id) => round.causes.find((c) => String(c.id) === String(id))?.name ?? `cause ${id}`;
  // When the counters throw a count out, their own count is accepted in the same transaction.
  const settled = new Set(round.events.filter((e) => e.name === 'CountRejected').map((e) => e.tx));
  const wrong = new Set(round.events.filter((e) => e.name === 'CountRejected').map((e) => String(e.args.postId)));
  const say = (e) => (e.name === 'CountFinal' && settled.has(e.tx)
    ? `The counters' own count for ${nameOf(e.args.causeId)} was used in its place.` : EVENT_TEXT[e.name](e.args, nameOf, wrong.has(String(e.args.postId))));
  const lines = round.events.filter((e) => EVENT_TEXT[e.name]).slice(0, 14).map((e) =>
    el('li', {}, el('span', { text: say(e) }), txLink(e.tx)));
  $('#events').replaceChildren(...(lines.length ? lines : [el('li', { class: 'empty', text: 'Nothing yet.' })]));

  const address = (a) => (round.chain.explorer ? el('a', { href: `${round.chain.explorer}/address/${a}`, rel: 'noopener', target: '_blank', text: a }) : el('code', { text: a }));
  const facts = [
    ['The match contract', address(round.hatful)],
    ['The match token (pZEC)', address(round.token)],
    ["The giver's pass", round.pass ? address(round.pass) : 'not in this round'],
    ...(round.agent ? [['Who posts the counts', el('a', { href: `${round.chain.explorer}/nft/${round.agent.list}/${round.agent.id}`, rel: 'noopener', target: '_blank', text: `Agent ${round.agent.id} in BNB Chain's public list of agents` })]] : []),
    ['Zcash blocks counted', `${round.zcash.from} to ${round.zcash.tip}`],
    ['Time to challenge a count', round.rules ? `${round.rules.challengeSeconds} seconds` : ''],
    ["The keeper's own calls", round.mixnet?.on ? 'go through the Nym mixnet' : 'go direct in this round'],
    ['The round takes counts until', round.rules ? new Date(round.rules.postDeadline * 1000).toLocaleString('en', { dateStyle: 'long', timeStyle: 'short' }) : ''],
    ...round.causes.map((c) => [`Counting key: ${c.name}`, el('span', {}, el('code', { text: short(c.key, 18) }), ' ',
      el('button', { class: 'linkish', type: 'button', text: 'copy the whole key', onclick: (e) => copy(c.key, e.currentTarget) }))]),
  ];
  $('#facts').replaceChildren(...facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
  const select = $('#payout-cause');
  const withKey = round.causes.filter((c) => !/^0x0+$/.test(c.chain.zSigner));
  if (select.options.length !== withKey.length) select.replaceChildren(...withKey.map((c) => el('option', { value: String(c.id), text: c.name })));
  $('#payout').hidden = withKey.length === 0;
  const asleep = now - round.updatedAt;
  notice(round.testMode ? 'TEST MODE. The gifts on this page are invented by a test. They are not on any network.'
    : asleep > 180 ? `The keeper is asleep. It was here ${ago(asleep)} ago. You can still count the round yourself and ask BNB Chain. New gifts are counted when it wakes up.`
      : round.problem ? `The keeper has a problem: ${round.problem}` : '');
  $('#again').hidden = !round.zcash.lightServer;
  $('#passes').hidden = !round.pass;
  drawFlows();
  drawPasses();
  drawSent();
}

const seconds = (ms) => (ms < 950 ? `${(Math.max(ms, 50) / 1000).toFixed(1)} seconds` : plural(Math.round(ms / 1000), 'second', 'seconds'));
const ago = (s) => (s < 7200 ? plural(Math.round(s / 60), 'minute', 'minutes') : plural(Math.round(s / 3600), 'hour', 'hours'));

// ---- the private door: see web/src/private.js ----
let door = null;
async function privately() {
  door ??= await import('./vendor/private.js');
  return door;
}
/** Opens the mixnet tunnel while the visitor still reads or types, so the next press does not wait for it. */
const getReady = (...what) => privately().then(({ warm }) => warm(round, ...what)).catch(() => {});
// On a computer with a mouse the tunnel opens when somebody looks at the causes or the first buttons, giver or
// reader. So its opening says nothing about a gift, and the wait is shorter. A phone waits for a press: cover traffic costs data.
if (matchMedia('(hover: hover) and (pointer: fine)').matches && !navigator.connection?.saveData) {
  const first = new AbortController();
  for (const place of ['#start', '#causes']) $(place).addEventListener('pointermove', () => { first.abort(); getReady('page', 'chain'); }, { signal: first.signal });
}

// ---- the first two buttons ----
$('#start-give').addEventListener('click', () => {
  if (!round) return;
  // The cause where a gift unlocks the most match right now.
  const still = (c) => BigInt(c.chain.locked) - BigInt(c.chain.paid);
  openGive(round.causes.reduce((best, c) => (still(c) > still(best) ? c : best)));
});
$('#start-count').addEventListener('click', () => {
  $('#again').scrollIntoView();
  $('#again-go').click();
});

/**
 * A moment after the page, the browser of every visitor loads the same files: the mixnet program, the
 * counter and the proof maker. So no file is asked for at a private moment, and the host of this page
 * cannot tell a giver from a reader. A browser that saves data loads them when it needs them.
 */
async function loadEarly() {
  if (navigator.connection?.saveData) return;
  const files = await ask('vendor/files.json');
  for (const f of files) await fetch(f, { priority: 'low' }).then((r) => r.arrayBuffer());
}

function drawFlows() {
  const by = new Map();
  for (const q of door?.asked ?? []) {
    const line = by.get(q.host) ?? { n: 0, ms: [], mixnet: q.mixnet };
    line.n += 1;
    if (q.ms) line.ms.push(q.ms);
    by.set(q.host, line);
  }
  const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  $('#flows').replaceChildren(
    el('li', {}, el('span', { class: 'to', text: `${location.host} (this page)` }), el('span', { class: 'how', text: 'direct: the page, its news and the public block list' })),
    ...[...by].map(([host, l]) => el('li', {}, el('span', { class: 'to', text: host }),
      el('span', { class: 'how', text: `${l.mixnet ? 'through the mixnet' : 'on this computer'}: ${plural(l.n, 'question', 'questions')}${l.ms.length ? `, about ${seconds(middle(l.ms))} each` : ''}` }))),
    ...(blocked.size ? [el('li', {}, el('span', { class: 'to', text: [...blocked].join(', ') }), el('span', { class: 'how', text: 'BLOCKED by the browser: a direct way out' }))] : []),
  );
}
// The browser tells us when it stopped a direct call. That must never happen. If it does, the page shows it.
const blocked = new Set();
addEventListener('securitypolicyviolation', (e) => { if (e.effectiveDirective === 'connect-src') blocked.add(e.blockedURI); });

// ---- count it yourself ----
$('#again-go').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const say = (text, bad) => { $('#again-say').className = bad ? 'result bad' : 'result'; $('#again-say').textContent = text; };
  const bar = $('#again-bar');
  button.disabled = true;
  bar.hidden = false;
  $('#again-ticks').replaceChildren();
  const tick = (ok, head, more) => $('#again-ticks').append(el('li', { class: ok ? null : 'bad' }, el('div', {}, el('b', { text: head }), el('span', { text: more }))));
  try {
    const { countRound } = await privately();
    const a = await countRound(round, {
      say,
      step: ({ from, at, to, notes, done }) => {
        $('i', bar).style.width = `${(100 * (at - from + 1)) / (to - from + 1)}%`;
        const found = notes.filter((n) => n.gift).length;
        if (!done) return say(`Zcash block ${at.toLocaleString('en')} of ${to.toLocaleString('en')}: ${plural(found, 'gift', 'gifts')} found`);
        tick(true, `Your browser read ${(to - from + 1).toLocaleString('en')} Zcash blocks and found ${plural(found, 'gift', 'gifts')}.`, 'It used only the public counting keys. They can look, and they cannot spend.');
      },
    });
    const wrong = a.causes.filter((c) => !c.same);
    const newer = a.causes.reduce((n, c) => n + c.newer, 0);
    tick(!wrong.length, wrong.length ? `BNB Chain has another count for ${wrong.map((c) => c.name).join(' and ')}.` : 'BNB Chain has accepted the same counts.',
      a.causes.map((c) => `${c.name}: ${plural(c.gifts, 'gift', 'gifts')}, ${zec(c.heldZat)} ZEC, fingerprint ${short(c.root, 4)}`).join('. ') + (newer ? `. ${plural(newer, 'newer gift waits', 'newer gifts wait')} for the next count.` : '.'));
    const lost = a.missing.length;
    tick(!lost, lost ? `The independent Zcash server does not know ${plural(lost, 'payment', 'payments')}.` : `An independent Zcash server has ${a.gifts === 1 ? 'the payment' : a.gifts === 2 ? 'both payments' : `all ${a.gifts} payments`} too.`,
      `${new URL(round.zcash.lightServer).host} does not belong to this page. So the page could not invent a gift.`);
    say(wrong.length || lost ? 'Something does not fit. Do not trust this count.' : `Done. ${a.bytes < 1e6 ? `${Math.ceil(a.bytes / 1000)} KB` : `${(a.bytes / 1e6).toFixed(1)} MB`} of blocks in ${seconds(a.readMs)}.`, wrong.length || lost);
  } catch (err) {
    say(`The count stopped: ${err.shortMessage || err.message}`, true);
  }
  button.disabled = false;
  draw();
});

// ---- giver's passes. The secrets stay in this browser. ----
const KEPT = 'hatful-passes';
const kept = () => { try { return JSON.parse(localStorage.getItem(KEPT)) ?? []; } catch { return []; } };
const keep = (list) => { try { localStorage.setItem(KEPT, JSON.stringify(list)); } catch { /* a private window may refuse */ } };
const saysOf = new Map();
let passesDrawn = '';

/**
 * The secret for the next gift. It is written down before the gift is sent, so it cannot get lost.
 * `used` turns true when the note goes out. A secret that was only looked at serves the next gift.
 */
async function secretFor(cause, { used = false } = {}) {
  const spare = kept().find((p) => p.hatful === round.hatful && p.cause === cause.id && !p.used && !seenGift(cause, p));
  const { newPass } = spare ? {} : await privately();
  const p = spare ?? { hatful: round.hatful, cause: cause.id, ...newPass(), mark: undefined, at: Date.now() };
  keep([...kept().filter((x) => x.secret !== p.secret), { ...p, used }]);
  return p;
}
const change = (secret, what) => { keep(kept().map((x) => (x.secret === secret ? { ...x, ...what } : x))); draw(); };
const forget = (secret) => { keep(kept().filter((p) => p.secret !== secret)); draw(); };
const seenGift = (cause, p) => cause.seen.list.find((g) => g.note === p.note);

/** Sends one gift. When it surely did not go out, its secret waits for the next gift. */
async function sendGift(cause, send) {
  const p = await secretFor(cause, { used: true });
  try {
    return await send(p.note);
  } catch (e) {
    if (!e.unsure) change(p.secret, { used: false });
    throw e;
  }
}

function drawPasses() {
  const mine = kept().filter((p) => p.hatful === round.hatful);
  const rows = mine.map((p) => {
    const cause = round.causes.find((c) => c.id === p.cause);
    const g = cause && seenGift(cause, p);
    const crowd = cause ? cause.seen.list.filter((x) => x.height <= cause.chain.lastHeight && /^hatful gift [0-9a-f]{64}$/.test(x.note)).length : 0;
    const state = p.done ? 'done' : g && g.height <= cause.chain.lastHeight ? 'ready' : g ? 'count' : 'block';
    return { p, cause, state, crowd };
  }).filter((r) => r.cause && (r.p.used || r.state !== 'block'));
  const now = JSON.stringify(rows.map((r) => [r.p.secret, r.state, r.crowd, saysOf.get(r.p.secret)]));
  if (now === passesDrawn && $('#pass-list').childElementCount) return; // do not draw over an address someone is typing
  passesDrawn = now;
  $('#pass-list').replaceChildren(...(rows.length ? rows.map(passRow) : [el('li', { class: 'empty', text: 'You have no gift from this browser in this round yet. Give first, then come back.' })]));
}

function passRow({ p, cause, state, crowd }) {
  const said = saysOf.get(p.secret);
  const head = el('b', { text: `Your gift to ${cause.name}` });
  const drop = el('button', { class: 'linkish', type: 'button', text: 'Forget it in this browser', onclick: () => forget(p.secret) });
  if (state === 'done') {
    return el('li', {}, head, el('span', { text: `This address holds a giver's pass: ${p.done.holder}` }), el('span', {}, 'Transaction ', txLink(p.done.tx)), said ? el('p', { class: 'result', text: said }) : null, drop);
  }
  if (state !== 'ready') {
    return el('li', {}, head, el('span', { class: 'state', text: state === 'block' ? 'Waiting for the next Zcash block.' : 'In a Zcash block. Waiting for the next count on BNB Chain.' }), drop);
  }
  const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '0x…', 'aria-label': 'BNB Chain address for the pass' });
  return el('li', {}, head,
    el('span', { class: 'state', text: `Counted. Your proof hides you among ${plural(crowd, 'giver', 'givers')} of this cause.` }),
    el('label', {}, 'BNB Chain address that gets the pass. A fresh one is best.', input),
    el('button', { class: 'linkish', type: 'button', text: 'I have no address: make one up for this try. Nobody holds its key.', onclick: () => {
      input.value = '0x' + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');
    } }),
    el('div', { class: 'row' }, el('button', { class: 'btn felt', type: 'button', text: "Get my giver's pass", onclick: (e) => getPass(p, cause, input.value.trim(), e.currentTarget) })),
    el('p', { class: 'result', role: 'status', text: said ?? '' }), drop);
}

function loadProver() {
  if (globalThis.snarkjs) return globalThis.snarkjs;
  return new Promise((done, fail) => document.head.append(el('script', { src: 'vendor/snarkjs.min.js', onload: () => done(globalThis.snarkjs), onerror: () => fail(new Error('the proof maker did not load')) })));
}

async function getPass(p, cause, holder, button) {
  const out = button.closest('li').querySelector('.result');
  const say = (text, bad) => { out.className = bad ? 'result bad' : 'result'; out.textContent = text; };
  if (!/^0x[0-9a-fA-F]{40}$/.test(holder)) return say('That is not a BNB Chain address.', true);
  button.disabled = true;
  try {
    const { makePass } = await privately();
    getReady('page');
    say('Your computer makes the proof…');
    const { job: proof } = await makePass(round, { cause, secret: p.secret, holder, prover: await loadProver() });
    const a = await job('pass', proof, say);
    saysOf.set(p.secret, "BNB Chain accepted the proof. It does not know which gift was yours.");
    change(p.secret, { done: { tx: a.tx, holder: a.holder } });
  } catch (e) {
    say(e.shortMessage || e.message, true);
  }
  button.disabled = false;
}

function notice(text) {
  const box = $('#notice');
  box.hidden = !text;
  box.textContent = text;
}

async function copy(text, button) {
  try { await navigator.clipboard.writeText(text); button.textContent = 'copied'; } catch { button.textContent = 'could not copy'; }
}

// ---- the give sheet ----
let giving = null;
// With NoirWallet in this browser, the sheet shows that one way, and the others wait under one line. Looking for it asks nobody.
let noirHere = false;
setTimeout(() => import('./vendor/wallet.js').then((w) => w.hasWallet()).then((yes) => { noirHere = yes; }).catch(() => {}), 1200);
function openGive(c) {
  giving = c;
  gone = null;
  $('#give-name').textContent = c.name;
  $('#give-result').textContent = '';
  $('#give-result').className = 'result';
  $('#give-address').hidden = true;
  $('#give-sizes').replaceChildren(...round.house.giftSizes.map((size, i) =>
    el('label', {}, el('input', { type: 'radio', name: 'size', value: size, checked: i === 0 }), `${size} ZEC`)));
  $('#give-more').open = !noirHere;
  $('#give-more summary').hidden = !noirHere;
  drawHouse();
  $('#give').showModal();
  getReady('page', 'chain');
}
let sending = false;
let gone = null; // the gift that left from this sheet. The sheet follows it until BNB Chain has counted it.
function drawSent() {
  if (!gone) return;
  const c = round.causes.find((x) => x.id === gone.cause);
  const g = c.seen.list.find((x) => x.txid === gone.txid);
  const pass = round.pass ? " Your giver's pass waits lower on the page." : '';
  $('#give-result').textContent = !g ? `Sent. Payment number ${gone.txid}. It is counted after the next Zcash block, in about a minute.`
    : g.height <= c.chain.lastHeight ? `Your gift is counted on BNB Chain, and the match for it is paid as far as the sponsor's money goes.${pass} You can close this box.`
      : c.chain.post ? `Your gift is in a Zcash block. ${stateLine(c, Math.floor(Date.now() / 1000))}` : 'Your gift is in a Zcash block. The count goes to BNB Chain next.';
}
/** The house wallet's button: it follows the news, also while the sheet is open. */
function drawHouse() {
  const house = $('#give-house');
  const { gives } = round.house;
  house.hidden = $('#give-house-hint').hidden = gives === 'never';
  house.disabled = sending || gives !== 'now';
  house.textContent = { now: 'Drop a practice gift', soon: 'The house wallet gives again in two minutes', tomorrow: 'The house wallet gives again tomorrow' }[gives] ?? '';
}
const pickedSize = () => $('#give-sizes input:checked').value;

$('#give-house').addEventListener('click', async () => {
  const out = $('#give-result');
  sending = true;
  drawHouse();
  out.className = 'result';
  try {
    const a = await sendGift(giving, (note) => job('gift', { cause: giving.id, size: pickedSize(), note }, (text) => { out.textContent = text; }));
    gone = { cause: giving.id, txid: a.txid };
    drawSent();
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message;
  }
  sending = false;
  drawHouse();
});

$('#give-noir').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const out = $('#give-result');
  button.disabled = true;
  out.className = 'result';
  out.textContent = 'Looking for NoirWallet…';
  try {
    const { payHidden } = await import('./vendor/wallet.js');
    out.textContent = 'Your wallet asks you to approve the gift.';
    const txid = await sendGift(giving, (note) => payHidden({ to: giving.address, amount: pickedSize(), note, network: round.zcash.network === 'main' ? 'mainnet' : 'testnet' }));
    gone = { cause: giving.id, txid };
    drawSent();
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message || 'The wallet did not send the gift.';
  }
  button.disabled = false;
});

let own = null; // the secret whose note is on the sheet
$('#give-own').addEventListener('click', async () => {
  own = await secretFor(giving);
  $('#give-address').hidden = false;
  $('#give-addr-text').textContent = giving.address;
  $('#give-note-text').textContent = own.note;
  drawLink();
});
// The note travels in the link, in the form that Zcash wallets read (ZIP 321).
function drawLink() {
  if (own) $('#give-link').href = `zcash:${giving.address}?amount=${pickedSize()}&memo=${btoa(own.note).replace(/=+$/, '')}`;
}
$('#give-sizes').addEventListener('change', drawLink);
$('#give-copy').addEventListener('click', (e) => copy(giving.address, e.currentTarget));
$('#give-note-copy').addEventListener('click', (e) => { copy(own.note, e.currentTarget); change(own.secret, { used: true }); });
$('#give-link').addEventListener('click', () => change(own.secret, { used: true }));

$('#payout').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#payout-result');
  const cause = Number($('#payout-cause').value);
  const to = $('#payout-to').value.trim();
  out.className = 'result';
  try {
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('That is not a BNB Chain address.');
    getReady('page');
    const text = await (await privately()).payoutText(round, cause, to, (t) => { out.textContent = t; });
    out.textContent = 'Your wallet asks you to sign one line of text.';
    const { signText } = await import('./vendor/wallet.js');
    const { signature } = await signText(text, round.zcash.network === 'main' ? 'mainnet' : 'testnet');
    const a = await job('payout', { cause, to, signature }, (t) => { out.textContent = t; });
    out.textContent = `BNB Chain accepted the signature of the Zcash wallet. The match now goes to ${a.payout}.`;
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message || 'The wallet did not sign.';
  }
});

async function load() {
  try {
    const got = await ask(`/api/round${round?.mark ? `?have=${round.mark}` : ''}`);
    round = got.same ? { ...round, ...got } : got;
    draw();
    if ($('#give').open) drawHouse();
  } catch (e) {
    notice(`The page cannot reach its server: ${e.message}`);
  }
}

load();
setTimeout(() => loadEarly().catch(() => {}), 3000);
// The page asks for news while someone looks at it. When nobody touches it for three minutes, it asks less often.
let lastLoad = Date.now();
let lastTouch = Date.now();
for (const kind of ['pointerdown', 'pointermove', 'keydown', 'scroll']) addEventListener(kind, () => { lastTouch = Date.now(); }, { passive: true });
setInterval(() => {
  const every = ['localhost', '127.0.0.1'].includes(location.hostname) ? 4000 : Date.now() - lastTouch < 180000 ? 12000 : 45000;
  if (document.hidden || Date.now() - lastLoad < every) return;
  lastLoad = Date.now();
  load();
}, 1000);
setInterval(() => { if (round && !document.hidden && !$('#give').open) draw(); }, 1000);
