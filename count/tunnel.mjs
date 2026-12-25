// The settings of our mixnet tunnels, for the keeper and for a visitor's browser.
//
// Inside a tunnel, the name of a server is looked up at a public resolver. The library asks Quad9
// first, and Quad9 refuses many questions that come out of the mixnet: on 25 Dec 2026, 3 of 4 lookups
// got no answer there, and each one cost up to 8 seconds. So Cloudflare's resolver is first here.
// Measured in three runs each: a new name took 10.5 to 12.1 seconds with the library's order, and
// 2.6 to 3.7 seconds with this one.
const names = { dohEndpoints: ['https://1.1.1.1/dns-query', 'https://9.9.9.9/dns-query'], dnsTimeoutMs: 15000 };

/**
 * A visitor asks at a moment of their own, and that moment can give them away. So the browser keeps
 * all of Nym's cover traffic. It is about 14 MB a minute while the tunnel is open.
 */
export const VISITOR = names;

/**
 * The keeper asks by the clock, day and night, so its moments say nothing. It keeps the lighter part
 * of the cover traffic only: 1.3 MB a minute, and not 13.7. The answers take the same time.
 */
export const KEEPER = { ...names, disablePoissonTraffic: true };

/**
 * True when a tunnel is broken for good. The way out of the mixnet that it picked went silent, and the
 * library does not open another one. One lost question is not a dead tunnel.
 */
export const tunnelIsDead = (e) => /tunnel not ready|ExitSilent/.test(String(e?.message ?? e));
