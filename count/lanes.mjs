// Inside the mixnet a new connection to a server takes 5 to 11 seconds, and an open one answers in
// under a second (measured on 25 Dec 2026). So all questions to one server share one lane, one
// after the other. Only a long queue opens more lanes.
const MOST = 4; // lanes to one server
const LONG = 8; // questions that wait before one more lane opens

export function makeLanes() {
  const hosts = new Map();
  const next = (host) => {
    while (host.waiting.length && host.busy < Math.min(MOST, 1 + Math.floor(host.waiting.length / LONG))) {
      host.busy += 1;
      host.waiting.shift()().finally(() => { host.busy -= 1; next(host); });
    }
  };
  /** Runs `ask` when a lane to this server is free, and gives its answer. */
  return (name, ask) => new Promise((done, fail) => {
    if (!hosts.has(name)) hosts.set(name, { busy: 0, waiting: [] });
    const host = hosts.get(name);
    host.waiting.push(() => Promise.resolve().then(ask).then(done, fail));
    next(host);
  });
}
