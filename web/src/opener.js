// One counting worker. It gets the counter and the public keys once, and then part after part.
import { loadCounter } from '../../count/zcash.mjs';

let counter;
let keys;
onmessage = async ({ data }) => {
  try {
    postMessage({ id: data.id, answer: await work(data) });
  } catch (e) {
    postMessage({ id: data.id, error: e.message });
  }
};

async function work({ wasm, keys: given, body, key, note, tx }) {
  if (wasm) {
    counter = await loadCounter(wasm);
    keys = given;
    return true;
  }
  counter.start(true);
  for (const k of keys) counter.addKey(k);
  return body ? counter.scan(body) : counter.sealedNote(key, note, tx);
}
