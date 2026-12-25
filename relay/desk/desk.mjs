// The desk of the public page. It is one small object at Cloudflare. It holds the last news that the
// keeper brought, the jobs that wait for the keeper, and the answers. It holds no key and it can
// spend nothing. A visitor's network address is never kept: only a hash of it, with a random
// number that is thrown away each day, so the limits below can work.
import { DurableObject } from 'cloudflare:workers';

/**
 * Jobs that one visitor and all visitors together may ask for each day.
 *
 * This page runs on Cloudflare's free plan, so it must stay far inside the free numbers of a day
 * (100,000 calls and 100,000 rows written, read from the price page on 25 Dec 2026):
 *   the keeper calls every 12 seconds      7,200 calls, and it writes at most one row a minute: 1,440
 *   350 jobs of about 20 questions each    7,000 calls, 4 rows each: 1,400
 *   an open page asks 5 times a minute     100 visitors of 20 minutes: 10,000 calls
 * That is about 24,000 calls and 3,000 rows. Jobs come through the mixnet, where many visitors share
 * one address. So the limit for one address is loose, and the limit for all is the one that counts.
 */
export const LIMITS = { gift: [15, 100], match: [10, 60], payout: [10, 40], pass: [25, 150] };

const no = (status, error) => ({ status, body: { error } });
const yes = (body) => ({ status: 200, body });
const now = () => Math.floor(Date.now() / 1000);
const hash = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);

export class Desk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS news (id INTEGER PRIMARY KEY, view TEXT, mark TEXT, updatedAt INTEGER, chainTime INTEGER, seenAt INTEGER);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT, args TEXT, state TEXT, answer TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS used (day TEXT, who TEXT, kind TEXT, n INTEGER, PRIMARY KEY (day, who, kind));
      CREATE TABLE IF NOT EXISTS salt (day TEXT PRIMARY KEY, value TEXT);`);
    const kept = this.sql.exec('SELECT * FROM news WHERE id = 1').toArray()[0];
    this.news = kept ? { ...kept, view: JSON.parse(kept.view) } : null;
    this.written = kept?.seenAt ?? 0;
    this.asleepAfter = Number(env.ASLEEP_SECONDS || 180);
  }

  /** The round for the page. A page that has this news already gets only the clock. */
  round(have) {
    if (!this.news) return no(503, 'the keeper has not been here yet');
    const { view, mark, updatedAt, chainTime } = this.news;
    return yes(have === mark ? { same: true, updatedAt, chainTime } : { ...view, mark, updatedAt, chainTime });
  }

  /** What the page function needs to know before it asks a Zcash server for a visitor. */
  zcash(txid) {
    if (!this.news) return null;
    const { network, zcash, causes } = this.news.view;
    return { network, from: zcash.from, tip: zcash.tip, known: txid ? causes.some((c) => c.seen.list.some((g) => g.txid === txid)) : null };
  }

  /** A visitor asks for a job. */
  async ask(kind, args, address) {
    if (!Object.hasOwn(LIMITS, kind)) return no(404, 'no such job');
    if (!this.news || now() - this.news.seenAt > this.asleepAfter) return no(503, 'The keeper is asleep now. Please try again later.');
    const day = new Date().toISOString().slice(0, 10);
    const who = await hash(this.saltOf(day) + address);
    const [each, all] = LIMITS[kind];
    if (this.usedBy(day, 'all', kind) >= all) return no(429, 'That is all for today. The next day starts at midnight UTC.');
    if (this.usedBy(day, who, kind) >= each) return no(429, `One address gets ${each} of these a day. Please come back tomorrow.`);
    for (const w of ['all', who]) this.sql.exec('INSERT INTO used VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1', day, w, kind);
    const id = crypto.randomUUID();
    this.sql.exec("INSERT INTO jobs VALUES (?, ?, ?, 'new', NULL, ?)", id, kind, JSON.stringify(args), now());
    return yes({ job: id });
  }

  usedBy(day, who, kind) { return this.sql.exec('SELECT n FROM used WHERE day = ? AND who = ? AND kind = ?', day, who, kind).toArray()[0]?.n ?? 0; }

  /** The random number of today. At the first job of a new day, all that is left of the days before goes away. */
  saltOf(day) {
    const kept = this.sql.exec('SELECT value FROM salt WHERE day = ?', day).toArray()[0];
    if (kept) return kept.value;
    this.sql.exec('DELETE FROM salt');
    this.sql.exec('DELETE FROM used');
    this.sql.exec('DELETE FROM jobs WHERE at < ?', now() - 3600);
    const value = crypto.randomUUID() + crypto.randomUUID();
    this.sql.exec('INSERT INTO salt VALUES (?, ?)', day, value);
    return value;
  }

  job(id) {
    const j = this.sql.exec('SELECT state, answer FROM jobs WHERE id = ?', id).toArray()[0];
    if (!j) return no(404, 'no such job');
    return yes(j.state === 'ok' || j.state === 'bad' ? { done: true, ok: j.state === 'ok', answer: JSON.parse(j.answer) } : { done: false });
  }

  /** The keeper brings its news and its answers, and takes the waiting jobs along. */
  async keeper({ view, updatedAt, chainTime, answers = [] }) {
    const seenAt = now();
    if (view) this.news = { view, mark: await hash(JSON.stringify(view.causes) + JSON.stringify(view.events) + view.zcash.tip + view.problem) };
    if (!this.news) return yes({ jobs: [], again: true }); // this desk is new: it needs the whole news
    Object.assign(this.news, { updatedAt, chainTime, seenAt });
    if (view || seenAt - this.written >= 60) {
      this.sql.exec('INSERT OR REPLACE INTO news VALUES (1, ?, ?, ?, ?, ?)', JSON.stringify(this.news.view), this.news.mark, updatedAt, chainTime, seenAt);
      this.written = seenAt;
    }
    for (const a of answers) this.sql.exec('UPDATE jobs SET state = ?, answer = ? WHERE id = ?', a.ok ? 'ok' : 'bad', JSON.stringify(a.answer), a.id);
    const jobs = this.sql.exec("SELECT id, kind, args FROM jobs WHERE state = 'new' AND at > ? ORDER BY at", seenAt - 120).toArray();
    for (const j of jobs) this.sql.exec("UPDATE jobs SET state = 'taken' WHERE id = ?", j.id);
    return yes({ jobs: jobs.map((j) => ({ ...j, args: JSON.parse(j.args) })) });
  }
}

export default { fetch: () => new Response('This is the desk. The page is somewhere else.', { status: 404 }) };
