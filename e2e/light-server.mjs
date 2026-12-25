// Stand ins for two Zcash servers, for the automated play-throughs:
//   a public light server   It gives out real blocks of the Zcash practice network that were saved in
//                           count/test/real-blocks.json, in the way a real one does (gRPC over the web).
//                           It can also lie, so the tests can see who notices.
//   the house wallet        It says "sent" to every gift and writes it down. No coin moves.
// Usage: node e2e/light-server.mjs <port>
import http from 'node:http';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { root } from '../server/config.mjs';

export const real = JSON.parse(fs.readFileSync(root('count/test/real-blocks.json'), 'utf8'));
const bytes = Buffer.from(real.blocks, 'base64');
const blocks = [];
for (let at = 0; at < bytes.length;) { const end = at + 5 + bytes.readUInt32BE(at + 1); blocks.push(bytes.subarray(at, end)); at = end; }

// ---- the few parts of protobuf that a compact block needs ----
const number = (n) => { const out = []; do { const b = n % 128; n = Math.floor(n / 128); out.push(n ? b + 128 : b); } while (n); return Buffer.from(out); };
function readNumber(buf, at) { let v = 0, m = 1, b; do { b = buf[at++]; v += (b & 127) * m; m *= 128; } while (b & 128); return [v, at]; }
function* fields(buf) {
  for (let at = 0; at < buf.length;) {
    const from = at;
    let tag; let len;
    [tag, at] = readNumber(buf, at);
    if ((tag & 7) === 2) { [len, at] = readNumber(buf, at); at += len; yield { id: tag >> 3, body: buf.subarray(at - len, at), whole: buf.subarray(from, at) }; }
    else { [len, at] = readNumber(buf, at); yield { id: tag >> 3, value: len, whole: buf.subarray(from, at) }; }
  }
}
export const frame = (message) => { const head = Buffer.alloc(5); head.writeUInt32BE(message.length, 1); return Buffer.concat([head, message]); };

/** The same block without any payment in it. Its height and its hashes stay, so it still fits in the chain. */
export const emptied = (framed) => frame(Buffer.concat([...fields(framed.subarray(5))].filter((f) => f.id !== 7).map((f) => f.whole)));
export const framesOf = (body) => { const out = []; for (let at = 0; at < body.length;) { const end = at + 5 + body.readUInt32BE(at + 1); out.push(body.subarray(at, end)); at = end; } return out; };

if (process.argv[1]?.endsWith('light-server.mjs')) {
  let hidden = []; // blocks that this server says are empty
  let questions = 0;
  const sent = []; // the gifts of the house wallet
  const wallet = {
    getbalances: () => ({ mine: { trusted: 1, untrusted_pending: 0 } }),
    z_getaddressforaccount: () => ({ address: 'the house' }),
    z_sendmany: ([, outputs]) => { sent.push({ ...outputs[0], txid: randomBytes(32).toString('hex') }); return `opid-${sent.length - 1}`; },
    z_getoperationstatus: ([[id]]) => [{ status: 'success', result: { txid: sent[id.slice(5)].txid } }],
  };
  http.createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'grpc-status,grpc-message' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (req.url.startsWith('/hide/')) { hidden = req.url.slice(6).split(',').filter(Boolean).map(Number); res.writeHead(200, cors); return res.end('ok'); }
    const parts = [];
    for await (const p of req) parts.push(p);
    if (req.url === '/notes') return res.end(JSON.stringify({ questions, sent }));
    if (req.url === '/') {
      const { method, params } = JSON.parse(Buffer.concat(parts));
      return res.end(JSON.stringify({ result: wallet[method](params) }));
    }
    questions += 1;
    const ask = [...fields(Buffer.concat(parts).subarray(5))];
    const height = (f) => [...fields(f.body)][0].value;
    let out;
    if (req.url.endsWith('GetLatestBlock')) out = [frame(Buffer.concat([number(8), number(real.to)]))];
    if (req.url.endsWith('GetBlockRange')) {
      const [from, to] = [height(ask[0]), height(ask[1])];
      out = blocks.slice(from - real.from, to - real.from + 1).map((b, i) => (hidden.includes(from + i) ? emptied(b) : b));
    }
    if (req.url.endsWith('GetTransaction')) {
      const tx = Buffer.from(real.payments[Buffer.from(ask.find((f) => f.id === 3).body).reverse().toString('hex')] ?? '', 'base64');
      out = [frame(Buffer.concat([number(10), number(tx.length), tx]))];
    }
    const closing = Buffer.from('grpc-status:0\r\n');
    const last = frame(closing);
    last[0] = 0x80;
    res.writeHead(200, { ...cors, 'content-type': 'application/grpc-web+proto' });
    res.end(Buffer.concat([...out, last]));
  }).listen(Number(process.argv[2]), '127.0.0.1');
}
