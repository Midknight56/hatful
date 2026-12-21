// A small client for zecd, the open source Zcash wallet server (github.com/valargroup/zecd).
// Hatful uses two of them:
//   the counter   holds only the causes' public counting keys. It can read gifts. It cannot spend.
//   the house     a practice wallet that sends a real hidden practice gift when a visitor asks.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/**
 * Read a password without ever printing it.
 * "wsl:<distro>:<path>" reads a file inside Windows Subsystem for Linux. Anything else is a file path.
 */
export function readSecret(spec) {
  if (!spec) throw new Error('no password source given');
  if (spec.startsWith('wsl:')) {
    const [, distro, ...rest] = spec.split(':');
    return execFileSync('wsl.exe', ['-d', distro, '--', 'cat', rest.join(':')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  }
  return fs.readFileSync(spec, 'utf8').trim();
}

export class Zecd {
  /** @param url for example http://127.0.0.1:18900  @param wallet name of the wallet on that server, or null */
  constructor({ url, user = 'practice', password, wallet = null, timeoutMs = 30000 }) {
    this.url = url.replace(/\/$/, '') + (wallet ? '/wallet/' + wallet : '/');
    this.auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    this.timeoutMs = timeoutMs;
  }

  async call(method, params = []) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: this.auth },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'hatful', method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { throw new Error(`wallet server answered ${res.status}: ${text.slice(0, 200)}`); }
    if (body.error) throw new Error(`wallet server: ${body.error.message || JSON.stringify(body.error)}`);
    return body.result;
  }

  height() { return this.call('getblockcount'); }
  balance() { return this.call('getbalance'); }

  /** Every payment of this wallet, oldest pages included. */
  async payments() {
    const out = [];
    const page = 500;
    for (let skip = 0; ; skip += page) {
      const part = await this.call('listtransactions', ['*', page, skip, true]);
      out.push(...part);
      if (part.length < page) break;
    }
    return out;
  }

  /** Send a hidden payment with a sealed note. Returns the transaction id when the wallet has built it. */
  async sendHidden(to, amountZec, note = '') {
    const from = await this.call('z_getaddressforaccount', [0]).then((r) => r.address ?? r).catch(() => null);
    const memo = Buffer.from(note, 'utf8').toString('hex');
    const outputs = [{ address: to, amount: Number(amountZec), ...(memo ? { memo } : {}) }];
    const op = await this.call('z_sendmany', [from ?? 'ANY_TADDR', outputs, 1]);
    const id = typeof op === 'string' ? op : op.opid;
    for (let i = 0; i < 60; i++) {
      const [status] = await this.call('z_getoperationstatus', [[id]]);
      if (status?.status === 'success') return status.result.txid;
      if (status?.status === 'failed') throw new Error('the wallet could not send: ' + (status.error?.message || 'unknown reason'));
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error('the wallet is still building the payment');
  }
}
