// The Nym mixnet tunnel, in a thread of its own. web/src/tunnel.js starts it, asks it and ends it.
import { mixFetch, setupMixTunnel } from '@nymproject/mix-fetch';
import { VISITOR } from '../../count/tunnel.mjs';

const why = (e) => String(e?.message ?? e);
const ready = setupMixTunnel(VISITOR);
ready.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: why(e) }));

onmessage = async ({ data: { id, url, init } }) => {
  try {
    await ready;
    const res = await mixFetch(url, init);
    const body = await res.arrayBuffer();
    postMessage({ id, answer: { status: res.status, statusText: res.statusText, headers: [...res.headers], body } }, [body]);
  } catch (e) {
    postMessage({ id, error: why(e) });
  }
};
