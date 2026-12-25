# Routing report

Who asks is as private as what is asked. This report shows where each call of Hatful goes on BNB Smart Chain Testnet, and proves it from the outside.

Made on 2026-12-25 19:56 UTC by `node scripts/routing-report.mjs bscTestnet`. [The numbers behind it](routing-report.json).

## In short

| Check | Result |
|---|---|
| The keeper made no connection around the mixnet | PASS |
| The watch sees a direct call that is made on purpose | PASS |
| An echo service sees another address for the keeper | PASS |
| An echo service sees another address for the visitor | PASS |
| The browser refuses a direct call from the page | PASS |
| The page reached no other host directly, by the browser's own network log | PASS |
| While the visitor did private things, the page asked its own host for no file | PASS |
| The house wallet reaches Zcash through the mixnet, and not at all without it | PASS |

The keeper has kept a record of every call since the round began: **1,312 calls through the Nym mixnet, 0 around it.**

## 1. Every flow and its route

Three programs make calls.

| Who asks | What | Where | Route | What the other side could learn without the mixnet |
|---|---|---|---|---|
| Keeper | Read the round, post counts, make them final, give passes | `bsc-testnet-rpc.publicnode.com` | mixnet | Which network address runs the count, and which person it belongs to |
| Keeper | Read every new block, and each payment to a cause | `zcash-testnet.chainsafe.dev` | mixnet | Which hidden payments belong to a cause. The question alone gives it away |
| Keeper | Bring the news to the public page, take its jobs | `hatful.pages.dev` | mixnet | Where the keeper runs |
| Visitor's browser | Is my gift counted? What has BNB Chain accepted? | `bsc-testnet-rpc.publicnode.com` | mixnet | That this person asks about this gift |
| Visitor's browser | Is this payment really on Zcash? | `zcash-testnet.chainsafe.dev` | mixnet | The same, on the Zcash side |
| Visitor's browser | Drop a practice gift, lock a match, move a payout, send the proof for a pass | `hatful.pages.dev` | mixnet | Which network address is behind this gift, this match or this pass |
| House wallet | Read blocks and send practice gifts | `testnet.zec.rocks:443` | mixnet | Which network address sent a gift |
| Visitor's browser | Load the page and its files, its news and the public block list | `hatful.pages.dev` | **direct** | Only that somebody opened the page. See part 6 |
| Keeper and browser | The tunnel's own two connections | `validator.nymtech.net` and an entry gateway | **direct** | Only that somebody uses Nym. See part 6 |

## 2. The keeper's own record

From 2026-12-25 18:38 UTC to 2026-12-25 19:56 UTC, over 7 starts of the program. No call failed.

| Host | Call | What for | Calls | Middle time |
|---|---|---|---|---|
| `hatful.pages.dev` | `/keeper` | bring the news to the public page and take its jobs | 348 | 913 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_call` | read the contracts | 248 | 1,798 ms |
| `zcash-testnet.chainsafe.dev` | `GetLatestBlock` | ask for the newest Zcash block | 241 | 778 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_blockNumber` | ask for the newest block | 161 | 726 ms |
| `zcash-testnet.chainsafe.dev` | `GetBlockRange` | read the new Zcash blocks | 117 | 778 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getLogs` | read what happened in the round | 84 | 798 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getTransactionReceipt` | wait for a transaction | 64 | 823 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getTransactionCount` | number the next transaction | 13 | 746 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_estimateGas` | work out the fee | 13 | 1,491 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_sendRawTransaction` | send a transaction: post a count, make it final, give a pass | 13 | 827 ms |
| `zcash-testnet.chainsafe.dev` | `GetTransaction` | read one payment to a cause | 10 | 2,602 ms |

Connections around the mixnet in all that time: **0**.

## 3. The address, seen from outside

An echo service (https://api.ipify.org) tells each caller which network address it sees.

| Who asks | Through the mixnet | Direct |
|---|---|---|
| Keeper | 185.165.171.87 | 203.0.113.7 (a stand in: the real address is never written down) |
| Visitor's browser | 103.82.101.69 | 203.0.113.7 (a stand in: the real address is never written down) |
| House wallet (its proxy) | 185.191.239.157 | 203.0.113.7 (a stand in: the real address is never written down) |

Result: PASS. The echo service never saw our own address.

## 4. The bypass check

**The keeper finds a bypass and stops.** Node.js reports every new connection of the program (the channel `net.client.socket`). After the tunnel is up, a connection to any other host is a bypass. The keeper looks for one before each pass. After one bypass it posts nothing more.

| Connection of this check | Number |
|---|---|
| `validator.nymtech.net:443`, the tunnel itself | 3 |
| the entry gateway (port 9001), the tunnel itself | 2 |
| Any other host while the keeper did its work | 0 |
| Control: one direct call on purpose | found |

**The browser cannot make a bypass.** The rules of the page (`content-security-policy`) allow connections to the page itself and to the mixnet only. The browser enforces them, not our code.

| What the browser reached, by its own network log | Requests |
|---|---|
| `hatful.pages.dev`, the page itself | 29 |
| `validator.nymtech.net`, the list of mixnet nodes | 14 |
| A Nym entry gateway, the tunnel itself | 2 |
| `content-autofill.googleapis.com`. Chrome's own helper for form fields. The browser asks it, not the page | 1 |
| `bsc-testnet-rpc.publicnode.com` | 0 |
| `zcash-testnet.chainsafe.dev` | 0 |
| Control: one direct call from the page, on purpose | refused by the browser |

In the same visit the page asked 10 private questions through the mixnet (`hatful.pages.dev`, `bsc-testnet-rpc.publicnode.com`, `zcash-testnet.chainsafe.dev`). It opened the sheet to give, asked about one gift, and counted the whole round again. The direct comparison in part 5 came from an empty page, so it is not in this list.

**This check found a side door, and we shut it.** On 25 Dec 2026 the log showed 2 direct calls to `a.nel.cloudflare.com`. Cloudflare adds a line to every answer of a page it hosts. The line asks the browser to report each call that fails. No line of our code made those calls, and the rules of the page cannot stop them. Now every answer of the page carries its own line that switches the reports off, Cloudflare leaves that line alone, and a test checks it (`e2e/public.mjs`).

**Our own host learns nothing from the timing of files.** The browser of every visitor loads the same files a moment after the page: the mixnet program, the counter and the proof maker. While this visitor did the private things, the page asked its own host for the news (2 times) and the public block list and the payments in the count (5 times), and for no file. After a job the page waits for its next usual look at the news, so a direct question never follows a private one in the same second.

**The house wallet fails closed.** It is a wallet server in its own right, so it goes through Nym's SOCKS proxy client. With a proxy address where nothing listens, it does not start to talk directly: it stops. Checked on 2026-12-25 with `scripts/zcash/nym-proxy-check.sh`.

## 5. Latency

The middle of 3 runs, in the same minute, from the same computer.

| Flow | Mixnet | Direct |
|---|---|---|
| Keeper. BNB Chain: read the round contract | 796 ms | 81 ms |
| Keeper. BNB Chain: read what happened in the round | 674 ms | 88 ms |
| Keeper. BNB Chain: send a signed transaction (one that the chain already has) | 725 ms | 135 ms |
| Keeper. Zcash: ask for the newest block | 649 ms | 247 ms |
| Keeper. Zcash: read 20 blocks | 1,597 ms | 178 ms |
| Keeper. Zcash: read one payment to a cause | 1,938 ms | 126 ms |
| Visitor's browser. BNB Chain: read the round contract | 839 ms | 265 ms |
| Visitor's browser. Zcash: ask for the newest block | 947 ms | 165 ms |
| Visitor's browser. The page: ask for the answer to a job | 770 ms | 44 ms |
| House wallet. Zcash: ask for the newest block (with its start) | 7,128 ms | 432 ms |

The tunnel opens once for each start: 5,924 ms for the keeper, 7,104 ms in the browser.

Nobody waits for the keeper: it counts beside a Zcash chain that makes a block about every 25 seconds. A visitor's first private answer came 21.2 seconds after the press, because the tunnel and the connection inside it open first. The page begins with both when the sheet to give opens, so most of that time passes while the visitor reads. After that an answer takes about 0.8 seconds.

**The name of a server is looked up inside the tunnel too.** The library asks Quad9 first, and Quad9 refused 3 of 4 questions that came out of the mixnet. That cost up to 8 seconds each time. With Cloudflare's resolver first, a new name took 2.6 to 3.7 seconds, and not 10.5 to 12.1 (three runs each, 25 Dec 2026).

**Cover traffic is a choice, and we made it twice.** An open tunnel sends messages with nothing in them, so nobody can see when a real one goes out. We measured four settings at the same time, on 25 Dec 2026:

| Setting | Data a minute with no question | Middle time of an answer | Used by |
|---|---|---|---|
| All cover traffic | 13.7 MB | 674 ms | **the visitor's browser**. A visitor asks at a moment of their own, and that moment must stay hidden. The page closes the tunnel after two quiet minutes |
| Without the steady stream | 1.3 MB | 593 ms | **the keeper** and the house wallet. They ask by the clock, day and night, so their moments say nothing |
| Without the loop messages | 9.1 MB | 723 ms | nobody |
| No cover traffic | 0.02 MB | 569 ms | nobody |


## 6. What stays outside the mixnet, and why

| Flow | Why it is direct |
|---|---|
| The tunnel's own connections | The client must reach the mixnet first. The gateway sees who connects, not what is asked or where it goes. |
| The page, its files, its news and the public block list | Every visitor loads the same files at the same point, and the list holds every block of the round. So loading it says nothing about any gift. It is also the one big load: 1.6 seconds for 20 blocks through the mixnet, 0.2 seconds direct (part 5), and a round has thousands of blocks. |
| The giver's own wallet | NoirWallet or any other Zcash wallet sends the gift by itself. Our page never sees that traffic, so it cannot route it. A giver can send it through NymVPN or Tor. |
| The house wallet server on the keeper's own computer | The call never leaves that computer. |
| The comparison in parts 3 and 5, and the controls in part 4 | Direct on purpose, after the work, to compare. |

## 7. Limits of these checks

- The keeper check sees new connections. It does not see UDP, and not a tunnel connection that is used again.
- The browser check reads the browser's own log. A browser extension could still talk by itself.
- The mixnet hides who asks. It does not hide a transaction that is on BNB Chain: that is public by design.

Overall: **PASS**
