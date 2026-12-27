// Asks a public Zcash light server for blocks and payments, over the web (gRPC in its web form).
// This file needs no other file, so the public page's small server can use it too.

/** Public light servers that answer a browser page. */
export const LIGHT_SERVERS = {
  test: 'https://zcash-testnet.chainsafe.dev',
  main: 'https://zcash-mainnet.chainsafe.dev',
};
const SERVICE = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/';

// ---- the few messages that go to a light server, in protobuf ----
const number = (n) => {
  const out = [];
  let v = BigInt(n);
  do { const b = Number(v & 0x7fn); v >>= 7n; out.push(v ? b | 0x80 : b); } while (v);
  return out;
};
const field = (id, bytes) => [...number((id << 3) | 2), ...number(bytes.length), ...bytes];
const blockId = (height) => [0x08, ...number(height)];
const frame = (message) => {
  const out = new Uint8Array(5 + message.length);
  new DataView(out.buffer).setUint32(1, message.length);
  out.set(message, 5);
  return out;
};

/** The parts of one protobuf message: [field number, number or bytes]. */
function* parts(bytes) {
  let at = 0;
  const num = () => { let v = 0n, s = 0n, b; do { b = bytes[at++]; v |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return Number(v); };
  while (at < bytes.length) {
    const tag = num();
    if ((tag & 7) === 0) yield [tag >> 3, num()];
    else if ((tag & 7) === 2) { const n = num(); yield [tag >> 3, bytes.subarray(at, at += n)]; }
    else throw new Error('the light server sent a message of an unknown kind');
  }
}

export const fromHex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

/** The height of one compact block, or null when the bytes are no block. */
export function heightOf(block) {
  try { for (const [id, value] of parts(block)) if (id === 2) return value; } catch { /* not a block */ }
  return null;
}

/** One public light server. It sees which blocks are asked for, and nothing about the keys. */
export class LightServer {
  constructor({ url, fetch: get = globalThis.fetch.bind(globalThis), timeoutMs = 60000 }) {
    Object.assign(this, { url: url.replace(/\/$/, ''), get, timeoutMs });
  }

  async ask(method, message) {
    const res = await this.get(this.url + SERVICE + method, {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1', accept: 'application/grpc-web+proto' },
      body: frame(message),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`the light server answered ${res.status}`);
    // When a request is refused at once, the reason stands in the headers and the body is empty.
    const refused = res.headers.get('grpc-status');
    if (refused && refused !== '0') throw new Error(`the light server refused: ${res.headers.get('grpc-message') || 'no reason given'} (code ${refused})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** The first message of an answer. */
  static first(body) {
    if (body.length < 5 || body[0] & 0x80) {
      const why = /grpc-message:\s*(.*)/i.exec(new TextDecoder().decode(body.subarray(5)))?.[1];
      throw new Error('the light server sent no answer' + (why ? ': ' + why.trim() : ''));
    }
    return body.subarray(5, 5 + new DataView(body.buffer, body.byteOffset).getUint32(1));
  }

  /** Height of the newest block. */
  async tip() {
    for (const [id, value] of parts(LightServer.first(await this.ask('GetLatestBlock', [])))) if (id === 1) return value;
    throw new Error('the light server did not say how high the chain is');
  }

  /** Whole compact blocks from one height to another, both included, as the counter reads them. */
  blocks(from, to) {
    return this.ask('GetBlockRange', [...field(1, blockId(from)), ...field(2, blockId(to))]);
  }

  /** One whole transaction, as it stands on the chain. */
  async transaction(txid) {
    const id = [...fromHex(txid)].reverse();
    for (const [f, value] of parts(LightServer.first(await this.ask('GetTransaction', field(3, id))))) if (f === 1) return value;
    throw new Error('the light server does not know this payment');
  }
}
