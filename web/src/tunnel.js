// The page's side of the mixnet tunnel. The tunnel itself runs in web/src/mixnet.js.
//
// An open tunnel sends cover traffic all the time, so nobody can see when a real question goes out.
// That is about 14 MB a minute. So the page opens a tunnel when somebody needs it, and closes it after
// two quiet minutes. The library cannot open a second tunnel after the first one, but a new thread can.
import { makeLanes } from '../../count/lanes.mjs';
import { tunnelIsDead } from '../../count/tunnel.mjs';

const QUIET = 120000;
const LATE = 60000; // a tunnel that does not open, or does not answer, in a minute is dead

let now = null;

/** Gives the open tunnel, or opens one. When none can open, this fails and nothing was asked. */
export async function openTunnel(say = () => {}) {
  now ??= start();
  const mine = now;
  if (!mine.ms) say('Opening a tunnel through the Nym mixnet, so nobody sees who asks…');
  await mine.ready;
  return mine;
}

function start() {
  const worker = new Worker(new URL('./mixnet.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  const inLane = makeLanes();
  const mine = { ms: 0 }; // how long it took to open
  const t0 = performance.now();
  let [last, next] = [Date.now(), 0];

  const close = (why) => {
    worker.terminate();
    clearInterval(clock);
    if (now === mine) now = null;
    for (const w of waiting.values()) { clearTimeout(w.late); w.fail(new Error(why)); }
    waiting.clear();
  };
  const clock = setInterval(() => { if (mine.ms && !waiting.size && Date.now() - last > QUIET) close('the tunnel was closed'); }, 5000);

  mine.ready = new Promise((done, fail) => {
    const stop = (why) => { clearTimeout(late); close(why); fail(new Error(`The mixnet did not open on this network (${why}). Nothing was sent.`)); };
    const late = setTimeout(() => stop('no answer in a minute'), LATE);
    worker.onerror = (e) => stop(e.message || 'its program did not load');
    worker.onmessage = ({ data }) => {
      last = Date.now();
      if (data.failed) return stop(data.failed);
      if (data.ready) { clearTimeout(late); mine.ms = Math.round(performance.now() - t0); return done(); }
      const w = waiting.get(data.id);
      if (!w) return;
      waiting.delete(data.id);
      clearTimeout(w.late);
      if (data.error) {
        w.fail(new Error(data.error));
        if (tunnelIsDead(data.error)) close('the way out of the mixnet went silent'); // the next question opens a new tunnel
        return;
      }
      const { body, ...head } = data.answer;
      w.done(new Response(body.byteLength ? body : null, head));
    };
  });
  mine.ready.catch(() => {});

  /** Sends one question through this tunnel. It works like the browser's own fetch. */
  mine.send = (url, init) => inLane(new URL(url).host, () => ask(url, init));
  const ask = (url, init = {}) => new Promise((done, fail) => {
    if (now !== mine) return fail(new Error('the tunnel was closed'));
    const id = ++next;
    last = Date.now();
    waiting.set(id, { done, fail, late: setTimeout(() => close('the mixnet gave no answer in a minute'), LATE) });
    const what = { headers: Object.fromEntries(new Headers(init.headers)) };
    for (const k of ['method', 'body']) if (init[k] != null) what[k] = init[k];
    worker.postMessage({ id, url: String(url), init: what });
  });
  return mine;
}
