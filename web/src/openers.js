// Opens the gifts of many blocks at the same time, in a few workers (helper threads of the browser).
// So the page stays smooth on a phone, and the count is several times faster.

/** @returns what count/zcash.mjs calls an opener */
export async function openers(wasm, keys, many = Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1))) {
  const waiting = new Map();
  let next = 0;
  const team = Array.from({ length: many }, () => {
    const worker = new Worker(new URL('./opener.js', import.meta.url), { type: 'module' });
    worker.busy = 0;
    const settle = (id, use) => { const w = waiting.get(id); waiting.delete(id); worker.busy -= 1; use(w); };
    worker.onmessage = ({ data }) => settle(data.id, (w) => (data.error ? w.fail(new Error(data.error)) : w.done(data.answer)));
    worker.onerror = (e) => { for (const w of waiting.values()) w.fail(new Error(e.message || 'a counting worker stopped')); waiting.clear(); };
    return worker;
  });
  const ask = (worker, what) => new Promise((done, fail) => {
    const id = ++next;
    waiting.set(id, { done, fail });
    worker.busy += 1;
    worker.postMessage({ id, ...what });
  });
  const free = () => team.reduce((a, b) => (b.busy < a.busy ? b : a));
  await Promise.all(team.map((w) => ask(w, { wasm, keys })));
  return {
    atOnce: many + 2,
    open: (body) => ask(free(), { body }),
    sealedNote: (key, note, tx) => ask(free(), { key, note, tx }),
    close: () => team.forEach((w) => w.terminate()),
  };
}
