# How to run Hatful

## What you need
- Node 22 or newer.
- For real hidden gifts on the Zcash practice network: `zecd`, the open source Zcash wallet server (github.com/valargroup/zecd), on Linux or inside Windows Subsystem for Linux.
- Nothing costs money. Every coin here is a practice coin.

## The checks
```bash
npm install
npm test        # contract, keeper and counting tests
npm run e2e     # the play through in a hidden browser (it invents its own Zcash network)
```

## A practice round on your own computer
1. Make the Zcash side once (inside Linux):
   ```bash
   bash scripts/zcash/setup-practice-round.sh > deployments/zcash-practice.json
   ```
   It makes three cause wallets and one look only counter, and prints their public parts.
2. Write a file named `.env.local` in the repo folder. It is never put in git:
   ```
   ZCASH_COUNTER_RPC=http://127.0.0.1:18900
   ZCASH_COUNTER_PASSWORD=<path of the counter's rpc.password file>
   ZCASH_HOUSE_RPC=http://127.0.0.1:18899
   ZCASH_HOUSE_PASSWORD=<path of the house wallet's rpc.password file>
   ZCASH_COUNTER_START=<command that starts the counter, if the demo should start it>
   ZCASH_HOUSE_START=<command that starts the house wallet, if the demo should start it>
   ```
   A password path that begins with `wsl:<distro>:` is read from inside Windows Subsystem for Linux.
   Leave the two HOUSE lines out if you have no house wallet. Then visitors pay from their own wallet.
3. Start it:
   ```bash
   npm run demo
   ```
   Open http://localhost:4880.

## The counter through the Nym mixnet
The counter can reach the Zcash light server through Nym, so that server cannot tie the counted causes to your network address.
1. Inside Linux, once: `bash scripts/zcash/nym-proxy.sh setup <provider address>`. It downloads Nym's SOCKS proxy client from Nym's official release and checks its published hash. A provider is the Nym address of an exit gateway. Nym's API lists them.
2. Keep it running: `bash scripts/zcash/nym-proxy.sh run`. It listens on 127.0.0.1:1080.
3. Start the counter with `--proxy socks5://127.0.0.1:1080`.
4. Prove it: `bash scripts/zcash/nym-proxy-check.sh > docs/zcash-link-check.json`, then `node scripts/routing-report.mjs bscTestnet` writes `docs/ROUTING-REPORT.md`.

In `.env.local`, `ZCASH_NYM_START` and `ZCASH_COUNTER_START` let `npm run demo` start both.
To stop the Linux programs: `bash scripts/zcash/stop-practice-servers.sh all`.

## Count it yourself
Anyone can check a round with nothing but its public parts.
1. Run your own `zecd` with look only wallets made from the counting keys in `deployments/zcash-practice.json` (`zecd init --wallet <name> --ufvk <key>`).
2. Point `ZCASH_COUNTER_RPC` and `ZCASH_COUNTER_PASSWORD` at it.
3. Run:
   ```bash
   node scripts/recount.mjs local
   ```
   It prints your own count beside the count that the contract accepted, and says if they match.

## A round on the BNB practice network (chain 97)
1. Write a keys file outside the repo: nine private keys, one per line, in this order:
   organizer, house sponsor, poster, three counters, three payout addresses.
   Only the first three need practice BNB for fees.
2. Run:
   ```bash
   HATFUL_KEYS_FILE=<that file> npx hardhat compile
   HATFUL_KEYS_FILE=<that file> node scripts/deploy.mjs bscTestnet
   HATFUL_KEYS_FILE=<that file> node server/server.mjs bscTestnet
   ```

## The parts
| Folder | What it is |
|---|---|
| `contracts/` | `Hatful.sol` holds each cause's locked match and pays it as counts come in. `PracticeZec.sol` is the practice match token |
| `count/` | Turns a cause's payment list into a count, and makes the proof for one gift |
| `server/` | The keeper (counts, posts, challenges, finalizes), and the web server |
| `web/` | The page |
| `scripts/` | Deploy, the demo starter, and the Zcash practice setup |
| `test/`, `count/test/`, `e2e/` | The checks |
