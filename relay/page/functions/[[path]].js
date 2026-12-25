// The door of the public page. The files of the page are served without it. It answers only:
//   GET  /api/round                 the last news of the round
//   POST /api/<job>                 a visitor asks for a job. The answer is a job number.
//   GET  /api/job/<number>          is that job done?
//   GET  /zcash/blocks/<from>/<to>  public Zcash blocks, the same for every visitor
//   GET  /zcash/payment/<number>    one payment that is in the count
//   POST /keeper                    the keeper's own door, with its key
import { LIGHT_SERVERS, LightServer } from '../../../count/light-server.mjs';
import { NO_REPORTS } from '../../../server/headers.mjs';

const json = ({ status, body }) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const no = (status, error) => json({ status, body: { error } });
const MOST_BLOCKS = 1000;

export async function onRequest(question) {
  const found = await answerTo(question);
  const answer = new Response(found.body, found); // a kept answer cannot be changed, so this is a new one
  for (const [name, value] of Object.entries(NO_REPORTS)) answer.headers.set(name, value);
  return answer;
}

async function answerTo({ request, env, waitUntil }) {
  const { pathname, searchParams, origin } = new URL(request.url);
  const desk = env.DESK.get(env.DESK.idFromName('hatful'));
  const [, area, what, id, more] = pathname.split('/');
  try {
    if (request.method === 'GET') {
      if (pathname === '/api/round') return json(await desk.round(searchParams.get('have')));
      if (area === 'api' && what === 'job') return json(await desk.job(String(id)));
      if (area === 'zcash') return await zcash({ request, env, waitUntil, desk, what, id, more });
    }
    if (request.method === 'POST') {
      if (pathname === '/keeper') return await keeper(request, env, desk);
      // Another website may not send jobs in the name of its visitors.
      if (![null, origin].includes(request.headers.get('origin'))) return no(403, 'jobs come from the page itself');
      const text = await request.text();
      if (text.length > 4000) return no(413, 'too much data');
      if (area === 'api' && !id) return json(await desk.ask(what, JSON.parse(text || '{}'), request.headers.get('cf-connecting-ip') ?? ''));
    }
    return no(404, 'no such question');
  } catch (e) {
    return no(e instanceof SyntaxError ? 400 : 502, e.message);
  }
}

async function keeper(request, env, desk) {
  const bytes = async (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const [a, b] = await Promise.all([bytes(request.headers.get('authorization') ?? ''), bytes('Bearer ' + env.KEEPER_KEY)]);
  if (!env.KEEPER_KEY || !crypto.subtle.timingSafeEqual(a, b)) return no(403, 'this door is for the keeper');
  return json(await desk.keeper(await request.json()));
}

/** Zcash blocks and payments from a public light server. That server sees this page, not the visitor. */
async function zcash({ request, env, waitUntil, desk, what, id, more }) {
  const url = new URL(request.url);
  url.search = '';
  const kept = await caches.default.match(url);
  if (kept) return kept;
  const [from, to] = [Number(id), Number(more)];
  const isRange = what === 'blocks' && /^\d{1,9}$/.test(id) && /^\d{1,9}$/.test(more);
  if (!isRange && !(what === 'payment' && /^[0-9a-f]{64}$/.test(id))) return no(404, 'no such question');
  const round = await desk.zcash(isRange ? null : id);
  if (!round) return no(503, 'the keeper has not been here yet');
  if (isRange && (from < round.from || to > round.tip || from > to || to - from >= MOST_BLOCKS)) return no(404, 'those blocks are not a part of this round');
  if (!isRange && !round.known) return no(404, 'that payment is not in this round');
  const server = new LightServer({ url: env.LIGHT_SERVER || LIGHT_SERVERS[round.network] });
  const body = isRange ? await server.blocks(from, to) : await server.transaction(id);
  // Old blocks never change, so they are kept for everyone. The newest hundred can still change.
  const old = isRange ? to <= round.tip - 100 : true;
  const answer = new Response(body, { headers: { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': old ? 'public, max-age=604800' : 'no-store' } });
  if (old) waitUntil(caches.default.put(url, answer.clone()));
  return answer;
}
