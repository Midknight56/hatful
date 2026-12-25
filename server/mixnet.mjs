// Sends this program's calls through the Nym mixnet, so nobody can tie them to this computer's
// network address: not the BNB Chain node, not the Zcash light server, not the public page.
// It also keeps two lists:
//   - every call it carries: what it asked, whom, how long it took. The routing report reads this.
//   - every connection that goes around it. One is enough to stop the keeper.
//
// The watch follows the method in Nym's own guide for a routing report: Node.js tells us about
// every new TCP connection, and after the tunnel is up, a connection to any host that is not a
// tunnel host is a bypass.
import dc from 'node:diagnostics_channel';
import { FetchRequest } from 'ethers';
import { KEEPER, tunnelIsDead } from '../count/tunnel.mjs';
import { readNote, writeNote } from './notes.mjs';

/**
 * True for an address that no call can leave the house with: this computer itself, or a private
 * address (RFC 1918), like the one of a Linux machine that runs inside Windows.
 */
export const isNear = (host) => ['::1', 'localhost'].includes(host) || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3})+$/.test(host);
const KEEP_TIMES = 400; // the newest times of each kind of call

/** What a call does, in the words of its own protocol: the methods of a chain call, or the path. */
export function kindsOf(url, body) {
  const { pathname } = new URL(url);
  const text = typeof body === 'string' ? body : body ? new TextDecoder().decode(body) : '';
  if (/^\s*[[{]/.test(text)) {
    try {
      const calls = [JSON.parse(text)].flat();
      if (calls[0]?.jsonrpc) return [...new Set(calls.map((c) => c.method))];
    } catch { /* not a chain call */ }
  }
  return [pathname.includes('CompactTxStreamer') ? pathname.split('/').pop() : pathname];
}

/** The list of calls. It is kept in a file, so it holds the whole life of a round. */
export class Flows {
  constructor(file = null, about = '') {
    const kept = file && readNote(file);
    this.file = file;
    this.data = kept?.about === about ? kept : { about, since: new Date().toISOString(), starts: [], around: [], flows: {} };
    this.data.around = this.data.around.filter((host) => !isNear(host));
  }

  /** Writes down each host that a call reached around the mixnet. A new start does not wipe the list. */
  sawAround(hosts) { this.data.around = [...new Set([...this.data.around, ...hosts])]; }

  note(url, kinds, ms, bytes, ok) {
    const { host } = new URL(url);
    for (const kind of kinds) {
      const f = (this.data.flows[`${host} ${kind}`] ??= { host, kind, calls: 0, failed: 0, bytes: 0, ms: [] });
      f.calls += 1;
      if (!ok) { f.failed += 1; continue; }
      f.bytes += bytes;
      f.ms.push(ms);
      if (f.ms.length > KEEP_TIMES) f.ms.shift();
    }
  }

  save() {
    if (!this.file) return;
    this.data.until = new Date().toISOString();
    writeNote(this.file, this.data);
  }
}

/** `onDead` is called when the tunnel is broken for good. Only a new program can open another one. */
export async function startMixnet({ flows = new Flows(), timeout = 60000, onDead = () => {} } = {}) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = major === 22 ? minor >= 17 : major === 24 ? minor >= 2 : major >= 25;
  if (!supported) throw new Error(`Node.js ${process.versions.node} does not report every connection. Use 22.17 or newer, or 24.2 or newer.`);

  const connections = [];
  let phase = 'setup';
  const onSocket = ({ socket }) => {
    const openedIn = phase;
    let host;
    let recorded = false;
    socket.once('lookup', (_error, _address, _family, name) => { host = name; });
    socket.on('connectionAttempt', (ip, port) => {
      if (recorded) return;
      recorded = true;
      connections.push({ phase: openedIn, host: host ?? ip, port });
    });
  };
  // Subscribe before the tunnel starts, so its own connections are known as tunnel hosts.
  dc.subscribe('net.client.socket', onSocket);

  const mix = await import('@nymproject/mix-fetch');
  const t0 = performance.now();
  await mix.setupMixTunnel(KEEPER);
  const setupMs = Math.round(performance.now() - t0);
  phase = 'app';
  flows.data.starts.push({ at: new Date().toISOString(), tunnelReadyMs: setupMs });

  /** The mixnet's fetch. It notes each call, and it gives up on a call that got lost. */
  const mixFetch = async (url, init = {}) => {
    const kinds = kindsOf(url, init.body);
    const started = performance.now();
    const limit = AbortSignal.timeout(timeout);
    try {
      const res = await mix.mixFetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit });
      const body = await res.arrayBuffer();
      flows.note(url, kinds, Math.round(performance.now() - started), body.byteLength, res.ok);
      return new Response(res.status === 204 ? null : body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      flows.note(url, kinds, 0, 0, false);
      if (tunnelIsDead(e)) onDead(e);
      throw e;
    }
  };

  // From here on, every ethers provider in this program sends its requests through the tunnel.
  FetchRequest.registerGetUrl(async (req) => {
    const res = await mixFetch(req.url, { method: req.method, headers: req.headers, body: req.body ?? undefined });
    return { statusCode: res.status, statusMessage: res.statusText, headers: Object.fromEntries(res.headers), body: new Uint8Array(await res.arrayBuffer()) };
  });

  const tunnelHosts = () => [...new Set(connections.filter((c) => c.phase === 'setup').map((c) => c.host))];
  return {
    setupMs,
    mixFetch,
    flows,
    connections,
    tunnelHosts,
    /** Name the phase of the work that follows: 'app', 'baseline' (direct on purpose) or 'control'. */
    setPhase: (name) => { phase = name; },
    /** Connections that went around the tunnel while the app did its work. */
    bypasses: () => {
      const allowed = new Set(tunnelHosts());
      return connections.filter((c) => c.phase === 'app' && !allowed.has(c.host) && !isNear(c.host));
    },
    stop: async () => {
      dc.unsubscribe('net.client.socket', onSocket);
      await mix.disconnectMixTunnel().catch(() => {});
    },
  };
}
