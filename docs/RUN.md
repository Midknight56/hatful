# How to run Hatful

Nothing here costs money. Every coin is a practice coin.

## Start in one minute
You need Node 22.17 or newer, or 24.2 or newer. Nothing else.
```bash
npm install
npm run demo
```
Open http://localhost:4880. A whole round runs on your own computer: a local test chain stands in for BNB Chain, and Zcash is invented. The page says TEST MODE then.

With real Zcash blocks and real hidden gifts:
```bash
npm run demo -- zcash
```
The keeper reads a public light server of the Zcash practice network and counts real gifts. Give one from your own wallet: NoirWallet in Testnet Mode, or any Zcash wallet on the practice network.

## The checks
```bash
npm test        # contracts, keeper, counter, and the public words
npm run e2e     # three play-throughs in a hidden browser
```
`npm run e2e` needs a Chromium. It finds the one of Playwright, or set `CHROME_PATH`.
| Run | What is real in it |
|---|---|
| `e2e/run.mjs` | The page, the server, the contracts. Zcash is invented, so gifts come at once |
| `e2e/count.mjs` | The same, with real Zcash blocks from a recording. The browser counts the round again, and a light server that lies is found out |
| `e2e/public.mjs` | The public page with its desk, in Cloudflare's own local program. The keeper comes to fetch the jobs |

## Count the live round again, on your own computer
It needs no key, no wallet and no trust in us:
```bash
node scripts/recount.mjs bscTestnet
```
It reads every Zcash block of the round, opens the gifts with the public counting keys, and compares with what BNB Chain has accepted. The button "Count the round in my browser" on the page does the same.

For a second opinion, `--second` asks a wallet server that other people wrote (`zecd`) for the same counts. See "The second opinion" below.

## Your own round on the BNB practice network (chain 97)
1. **The causes.** Each cause makes a Zcash wallet and exports its full viewing key. Make the counting key from it:
   ```bash
   node scripts/counting-key.mjs uviewtest1...
   ```
   The counting key shows only the gifts. It cannot spend, and it shows nothing of the wallet's other pools. Write the three public parts of each cause into `deployments/zcash-practice.json`. For three practice causes in one go, inside Linux:
   ```bash
   bash scripts/zcash/setup-practice-round.sh > causes.json
   node scripts/counting-key.mjs < causes.json > deployments/zcash-practice.json
   ```
2. **The keys.** Write a file outside the repo with nine private keys, one per line: organizer, house sponsor, poster, three counters, three payout addresses. Only the first three need practice BNB. Put its path into `.env.local` as `HATFUL_KEYS_FILE`.
3. **The round.** A first round costs about 0.0006 practice BNB. A later one costs about 0.0004, because the match token and the proof checker are used again.
   ```bash
   npx hardhat compile
   node scripts/deploy.mjs bscTestnet
   HATFUL_MIXNET=1 node server/server.mjs bscTestnet
   ```

## Settings
Write them into `.env.local` in the repo folder. Git never takes that file.
| Setting | What it does |
|---|---|
| `HATFUL_KEYS_FILE` | The file with the nine practice keys |
| `HATFUL_MIXNET=1` | Every call of the keeper goes through the Nym mixnet: BNB Chain, Zcash, the public page. One call that goes around it stops the keeper |
| `HATFUL_PUBLIC`, `HATFUL_PUBLIC_KEY` | The address of your public page, and the key of its keeper door |
| `ZCASH_LIGHT_SERVER` | Another public light server |
| `ZCASH_HOUSE_RPC`, `ZCASH_HOUSE_PASSWORD` | A `zecd` wallet server with practice coins, and the path of its password file. With it, visitors without a wallet can give a real practice gift. A path that begins with `wsl:<distro>:` is read inside Windows Subsystem for Linux |

## The public page
The page and its desk are free on Cloudflare: static files, one small function, one Durable Object. The keeper needs no open door: it visits the desk, brings the news and takes the waiting jobs along.
```bash
npx wrangler deploy -c relay/desk/wrangler.jsonc
npx wrangler pages secret put KEEPER_KEY --project-name <your project>
npm run build:public && npx wrangler pages deploy --cwd relay/page --branch main
```
Then set `HATFUL_PUBLIC` and `HATFUL_PUBLIC_KEY` for the keeper.

## Network privacy, checked
- `node scripts/routing-report.mjs bscTestnet` writes [the routing report](ROUTING-REPORT.md): every flow, the source address check, the bypass check and the times.
- The house wallet reaches the Zcash network through Nym's SOCKS proxy client. Inside Linux: `bash scripts/zcash/nym-proxy.sh setup <provider address>` once, then `bash scripts/zcash/nym-proxy.sh run`, and start `zecd` with `--proxy socks5://127.0.0.1:1080`. `bash scripts/zcash/nym-proxy-check.sh` proves that it holds.

## The second opinion
`bash scripts/zcash/setup-practice-round.sh second` also makes a `zecd` wallet server that can only look. Start it, set `ZCASH_COUNTER_RPC` and `ZCASH_COUNTER_PASSWORD`, and run `node scripts/recount.mjs bscTestnet --second`. It writes [`second-opinion.json`](second-opinion.json).

## The parts
| Folder | What it is |
|---|---|
| `contracts/` | `Hatful.sol` holds each cause's locked match and pays it as counts come in. `GiverPass.sol` gives a pass for a proof that names no gift. `PracticeZec.sol` is the practice match token |
| `counter/` | Our counter, in Rust. It opens the gifts in Zcash blocks with the counting keys. One small file runs in the browser and in the keeper. `counter/build.sh` builds it again |
| `count/` | Turns the opened gifts into a count, and makes the proof for one gift and for a pass |
| `server/` | The keeper: it counts, posts, challenges and makes counts final. Also the mixnet, and the page on this computer |
| `relay/` | The public page's desk and its door |
| `web/` | The page |
| `scripts/` | Deploy, the demo starter, the recount, the routing report, the Zcash practice setup |
| `test/`, `count/test/`, `counter/tests/`, `e2e/` | The checks |
