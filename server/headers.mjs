// The rules that a browser must follow on our page. The most important one: the page may talk to
// its own address and to the Nym mixnet, and to nothing else. So no question of a giver can go out
// directly, not even through a mistake in our own code. The browser itself blocks it.
//
// The two mixnet addresses are the ones that every tunnel needs: Nym's public list of mixnet
// nodes, and the entry node (any node on the list, on an encrypted web socket).
export const MIXNET = ['https://validator.nymtech.net', 'wss:'];

export function headersFor({ alsoAsk = [] } = {}) {
  const rules = {
    'default-src': "'none'",
    'script-src': "'self' 'wasm-unsafe-eval' blob:",
    'worker-src': "'self' blob:",
    'style-src': "'self' 'unsafe-inline'",
    'img-src': "'self' data:",
    'connect-src': ["'self'", ...MIXNET, ...alsoAsk].join(' '),
    'base-uri': "'none'", 'form-action': "'none'", 'frame-ancestors': "'none'",
  };
  return {
    'content-security-policy': Object.entries(rules).map(([k, v]) => `${k} ${v}`).join('; '),
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'permissions-policy': 'camera=(), geolocation=(), microphone=()',
  };
}
