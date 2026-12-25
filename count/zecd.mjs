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

  /**
   * The coins that can go out now, and all coins: change that waits for its blocks is in `all`.
   * While the wallet reads a new block, it calls every coin "not ready" for a few seconds. So a
   * zero is asked again before it is believed.
   */
  async money() {
    for (let tries = 1; ; tries++) {
      const { mine } = await this.call('getbalances');
      const all = mine.trusted + mine.untrusted_pending;
      if (mine.trusted > 0 || all === 0 || tries === 8) return { ready: mine.trusted, all };
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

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

  /** Sends a hidden payment with a sealed note. Gives the transaction id when the wallet has built it. */
  sendHidden(to, amountZec, note = '') {
    const memo = Buffer.from(note, 'utf8').toString('hex');
    return this.send([{ address: to, amount: Number(amountZec), ...(memo ? { memo } : {}) }]);
  }

  /** Sends one payment with one or more parts: [{ address, amount, memo }]. */
  async send(outputs) {
    const { address } = await this.call('z_getaddressforaccount', [0]);
    const op = await this.call('z_sendmany', [address, outputs, 1]);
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
