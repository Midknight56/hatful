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

async function ask(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'the server could not answer');
  return data;
}

function txLink(hash) {
  const text = short(hash);
  return round.explorer ? el('a', { href: `${round.explorer}/tx/${hash}`, rel: 'noopener', target: '_blank', text }) : el('code', { text });
}

// ---- tally marks: four strokes and a brass bar across them ----
function tally(n) {
  const box = el('div', { class: 'tally', 'aria-label': plural(n, 'gift', 'gifts') });
  if (n === 0) return box.append(el('span', { class: 'none', text: 'No gift yet' })), box;
  const shown = Math.min(n, 40);
  const ns = 'http://www.w3.org/2000/svg';
  for (let done = 0; done < shown; done += 5) {
    const k = Math.min(5, shown - done);
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 46 30');
    svg.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < Math.min(k, 4); i++) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', `M${6 + i * 10} 3v24`);
      p.setAttribute('stroke', '#1B2433'); p.setAttribute('stroke-width', '4'); p.setAttribute('stroke-linecap', 'round');
      svg.append(p);
    }
    if (k === 5) {
      const p = document.createElementNS(ns, 'path');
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
  const w = c.chain.waiting;
  if (c.seen.notInBlock.length) return `${plural(c.seen.notInBlock.length, 'gift', 'gifts')} seen. Waiting for the next Zcash block.`;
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
  const id = `${c.id}:${g.txid}:${g.index}`;
  const amount = waiting ? String(g.amount) : zec(g.zat);
  const chip = waiting ? el('span', { class: 'chip wait', text: 'seen' })
    : g.onBnb ? el('span', { class: 'chip on', text: 'counted on BNB Chain' }) : el('span', { class: 'chip', text: 'in a Zcash block' });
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
  open.checks.set(id, 'Asking BNB Chain…');
  draw();
  try {
    const a = await ask(`/api/proof?cause=${c.id}&txid=${g.txid}&index=${g.index}`);
    open.checks.set(id, a.countedOnBnbChain
      ? `BNB Chain says: this gift is in the accepted count. Payment ${short(a.txid, 8)}.`
      : 'BNB Chain says: not in an accepted count yet. Try again after the next count.');
  } catch (e) {
    open.checks.set(id, e.message);
  }
  draw();
}

function causeCard(c, now) {
  const locked = BigInt(c.chain.locked);
  const paid = BigInt(c.chain.paid);
  const pct = locked === 0n ? 0 : Number((paid * 1000n) / locked) / 10;
  const stamped = c.seen.gifts > 0 && c.seen.root === c.chain.giftsRoot;
  const slips = [
    ...c.seen.notInBlock.map((g) => slip(c, g, true)),
    ...c.seen.list.slice().reverse().slice(0, 4).map((g) => slip(c, g, false)),
  ];
  const over = Boolean(round.rules) && round.chain.now > round.rules.postDeadline && !c.chain.waiting;
  const matchOpen = open.match.has(c.id) && !over;
  const sizeRow = (onPick) => el('div', { class: 'row three' }, round.house.matchSizes.map((size) =>
    el('button', { class: 'btn small brass', type: 'button', text: `${size} pZEC`, disabled: open.busy.has(c.id), onclick: () => onPick(size) })));
  return el('article', { class: 'cause', id: `cause-${c.id}` },
    stamped ? el('div', { class: 'stamp', 'aria-label': 'Counted, not named' }, 'COUNTED,', el('br'), 'NOT NAMED') : null,
    el('h2', { text: c.name }),
    el('div', { class: 'count' },
      el('div', { class: 'fig' }, el('b', { text: zec(c.seen.heldZat) }), el('span', { text: 'ZEC given' })),
      el('div', { class: 'fig' }, el('b', { text: String(c.seen.gifts) }), el('span', { text: c.seen.gifts === 1 ? 'gift' : 'gifts' })),
      el('div', { class: 'fig' }, el('b', { text: '0' }), el('span', { text: 'names' })),
    ),
    tally(c.seen.gifts),
    el('div', { class: 'match' },
      el('div', { class: 'match-top' }, el('span', { text: 'Match locked on BNB Chain' }), el('span', { text: `${zec(locked)} pZEC` })),
      el('div', { class: 'bar', role: 'img', 'aria-label': `${pct} percent of the match is unlocked` }, el('i', { style: `width:${pct}%` })),
      el('div', { class: 'match-nums' }, el('span', {}, el('b', { text: zec(paid) }), ' paid to the cause'), el('span', {}, el('b', { text: zec(locked - paid) }), ' still locked')),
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
async function onCard(c, job) {
  if (open.busy.has(c.id)) return;
  open.busy.add(c.id);
  const say = (text) => { open.says.set(c.id, text); draw(); };
  try {
    await job(say);
    await load();
  } catch (e) {
    say(e.reason || e.shortMessage || e.message || 'That did not work.');
  }
  open.busy.delete(c.id);
  draw();
}

const lockMatch = (c, amount) => onCard(c, async (say) => {
  say('The house sponsor locks the match…');
  await ask('/api/house-match', { cause: c.id, amount });
  open.match.delete(c.id);
  say(`The house sponsor locked ${amount} pZEC.`);
});

const lockFromWallet = (c, amount) => onCard(c, async (say) => {
  say('Looking for your BNB Chain wallet…');
  const { lockMatchFromWallet } = await import('./vendor/chain.js');
  const zat = BigInt(Math.round(Number(amount) * 1e8));
  const a = await lockMatchFromWallet({ chain: round.chain, hatful: round.hatful, token: round.token, causeId: c.id, zat, say });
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
  MatchLocked: (a, n) => `A sponsor locked ${zec(a.amount)} pZEC of match for ${n(a.causeId)}.`,
  CountPosted: (a, n) => `A count was posted for ${n(a.causeId)}: ${plural(Number(a.gifts), 'gift', 'gifts')}, ${zec(a.heldZat)} ZEC, at Zcash block ${a.height}.`,
  CountChallenged: () => 'A count was challenged.',
  CountFinal: (a, n) => `The count for ${n(a.causeId)} became final.`,
  CountRejected: () => 'The counters threw out a wrong count. Its poster lost the bond.',
  CountVoid: () => 'A challenged count was dropped.',
  MatchPaid: (a, n) => `${zec(a.amount)} pZEC of match was paid to ${n(a.causeId)}.`,
  Refunded: (a, n) => `A sponsor took back ${zec(a.amount)} pZEC that no gift unlocked for ${n(a.causeId)}.`,
  PayoutChanged: (a, n) => `${n(a.causeId)} moved its payout address.`,
};

function draw() {
  if (!round) return;
  const now = Math.floor(Date.now() / 1000);
  $('#causes').replaceChildren(...round.causes.map((c) => causeCard(c, now)));

  const nameOf = (id) => round.causes.find((c) => String(c.id) === String(id))?.name ?? `cause ${id}`;
  // When the counters throw a count out, their own count is accepted in the same transaction.
  const settled = new Set(round.events.filter((e) => e.name === 'CountRejected').map((e) => e.tx));
  const say = (e) => (e.name === 'CountFinal' && settled.has(e.tx)
    ? `The counters' own count for ${nameOf(e.args.causeId)} was used in its place.` : EVENT_TEXT[e.name](e.args, nameOf));
  const lines = round.events.filter((e) => EVENT_TEXT[e.name]).slice(0, 14).map((e) =>
    el('li', {}, el('span', { text: say(e) }), txLink(e.tx)));
  $('#events').replaceChildren(...(lines.length ? lines : [el('li', { class: 'empty', text: 'Nothing yet.' })]));

  const address = (a) => (round.explorer ? el('a', { href: `${round.explorer}/address/${a}`, rel: 'noopener', target: '_blank', text: a }) : el('code', { text: a }));
  const facts = [
    ['The match contract', address(round.hatful)],
    ['The match token (pZEC)', address(round.token)],
    ['Newest Zcash block counted', String(round.zcash.tip)],
    ['Time to challenge a count', round.rules ? `${round.rules.challengeSeconds} seconds` : ''],
    ['The keeper\'s calls to BNB Chain', round.mixnet?.on ? 'go through the Nym mixnet' : 'go direct in this round'],
    ['The round takes counts until', round.rules ? new Date(round.rules.postDeadline * 1000).toLocaleString('en', { dateStyle: 'long', timeStyle: 'short' }) : ''],
    ...round.causes.map((c) => [`Counting key: ${c.name}`, el('span', {}, el('code', { text: short(c.key, 18) }), ' ',
      el('button', { class: 'linkish', type: 'button', text: 'copy the whole key', onclick: (e) => copy(c.key, e.currentTarget) }))]),
  ];
  $('#facts').replaceChildren(...facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
  const select = $('#payout-cause');
  const withKey = round.causes.filter((c) => !/^0x0+$/.test(c.chain.zSigner));
  if (select.options.length !== withKey.length) select.replaceChildren(...withKey.map((c) => el('option', { value: String(c.id), text: c.name })));
  $('#payout').hidden = withKey.length === 0;
  notice(round.testMode ? 'TEST MODE. The gifts on this page are invented by a test. They are not on any network.'
    : round.problem ? `The server has a problem: ${round.problem}` : '');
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
function openGive(c) {
  giving = c;
  $('#give-name').textContent = c.name;
  $('#give-result').textContent = '';
  $('#give-result').className = 'result';
  $('#give-address').hidden = true;
  $('#give-sizes').replaceChildren(...round.house.giftSizes.map((size, i) =>
    el('label', {}, el('input', { type: 'radio', name: 'size', value: size, checked: i === 0 }), `${size} ZEC`)));
  const house = $('#give-house');
  house.disabled = !round.house.canGive;
  house.textContent = round.house.canGive ? 'Drop a practice gift' : 'The house wallet rests now';
  $('#give').showModal();
}
const pickedSize = () => $('#give-sizes input:checked').value;

$('#give-house').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const out = $('#give-result');
  button.disabled = true;
  out.className = 'result';
  out.textContent = 'The house wallet builds a hidden payment…';
  try {
    const a = await ask('/api/house-gift', { cause: giving.id, size: pickedSize() });
    out.textContent = `Sent. Payment number ${a.txid}. It shows on the cause in a few seconds.`;
    await load();
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message;
  }
  button.disabled = !round.house.canGive;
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
    const txid = await payHidden({ to: giving.address, amount: pickedSize(), note: 'hatful gift', network: round.zcash.network === 'main' ? 'mainnet' : 'testnet' });
    out.textContent = `Sent from your wallet. Payment number ${txid}. It shows on the cause in a few seconds.`;
    await load();
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message || 'The wallet did not send the gift.';
  }
  button.disabled = false;
});

$('#give-own').addEventListener('click', () => {
  $('#give-address').hidden = false;
  $('#give-addr-text').textContent = giving.address;
  $('#give-link').href = `zcash:${giving.address}?amount=${pickedSize()}`;
});
$('#give-copy').addEventListener('click', (e) => copy(giving.address, e.currentTarget));

$('#payout').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#payout-result');
  const cause = Number($('#payout-cause').value);
  const to = $('#payout-to').value.trim();
  out.className = 'result';
  try {
    const { text } = await ask(`/api/payout-text?cause=${cause}&to=${encodeURIComponent(to)}`);
    out.textContent = 'Your wallet asks you to sign one line of text.';
    const { signText } = await import('./vendor/wallet.js');
    const { signature } = await signText(text, round.zcash.network === 'main' ? 'mainnet' : 'testnet');
    out.textContent = 'BNB Chain checks the signature…';
    const a = await ask('/api/move-payout', { cause, to, signature });
    out.textContent = `BNB Chain accepted the signature of the Zcash wallet. The match now goes to ${a.payout}.`;
    await load();
  } catch (err) {
    out.className = 'result bad';
    out.textContent = err.message || 'The wallet did not sign.';
  }
});

async function load() {
  try {
    round = await ask('/api/round');
    draw();
  } catch (e) {
    notice(`The page cannot reach its server: ${e.message}`);
  }
}

load();
setInterval(load, 4000);
setInterval(() => { if (round && !$('#give').open) draw(); }, 1000);
