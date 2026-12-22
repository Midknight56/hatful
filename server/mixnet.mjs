// Sends this program's BNB Chain calls through the Nym mixnet, so the RPC provider cannot tie the
// calls to this computer's network address. It also watches for any call that goes around it.
//
// The watch follows the method in Nym's own guide for a routing report: Node.js tells us about
// every new TCP connection, and after the tunnel is up, a connection to any host that is not a
// tunnel host is a bypass.
import dc from 'node:diagnostics_channel';
import { FetchRequest } from 'ethers';

const LOCAL = new Set(['127.0.0.1', '::1', 'localhost']);

export async function startMixnet() {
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
  await mix.setupMixTunnel();
  const setupMs = Math.round(performance.now() - t0);
  phase = 'app';
  // From here on, every ethers provider in this program sends its requests through the tunnel.
  FetchRequest.registerGetUrl(mix.mixGetUrl);

  const tunnelHosts = () => [...new Set(connections.filter((c) => c.phase === 'setup').map((c) => c.host))];
  return {
    setupMs,
    mixFetch: mix.mixFetch,
    connections,
    tunnelHosts,
    /** Name the phase of the work that follows: 'app', 'baseline' (direct on purpose) or 'control'. */
    setPhase: (name) => { phase = name; },
    /** Connections that went around the tunnel while the app did its work. Local addresses never leave this computer. */
    bypasses: () => {
      const allowed = new Set(tunnelHosts());
      return connections.filter((c) => c.phase === 'app' && !allowed.has(c.host) && !LOCAL.has(c.host));
    },
    stop: async () => {
      dc.unsubscribe('net.client.socket', onSocket);
      await mix.disconnectMixTunnel().catch(() => {});
    },
  };
}
