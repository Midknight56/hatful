# Routing report

Who asks is as private as what is asked. This report shows where each call of Hatful goes on BNB Smart Chain Testnet, and proves it from the outside.

Made on 2026-12-25 19:13 UTC by `node scripts/routing-report.mjs bscTestnet`. [The numbers behind it](routing-report.json).

## In short

| Check | Result |
|---|---|
| The keeper made no connection around the mixnet | PASS |
| The watch sees a direct call that is made on purpose | PASS |
| An echo service sees another address for the keeper | PASS |
| An echo service sees another address for the visitor | PASS |
| The browser refuses a direct call from the page | PASS |
| The page reached no other host directly, by the browser's own network log | PASS |
| The house wallet reaches Zcash through the mixnet, and not at all without it | PASS |

The keeper has kept a record of every call since the round began: **479 calls through the Nym mixnet, 0 around it.**

## 1. Every flow and its route

Three programs make calls.

| Who asks | What | Where | Route | What the other side could learn without the mixnet |
|---|---|---|---|---|
| Keeper | Read the round, post counts, make them final, give passes | `bsc-testnet-rpc.publicnode.com` | mixnet | Which network address runs the count, and which person it belongs to |
| Keeper | Read every new block, and each payment to a cause | `zcash-testnet.chainsafe.dev` | mixnet | Which hidden payments belong to a cause. The question alone gives it away |
| Keeper | Bring the news to the public page, take its jobs | `hatful.pages.dev` | mixnet | Where the keeper runs |
| Visitor's browser | Is my gift counted? What has BNB Chain accepted? | `bsc-testnet-rpc.publicnode.com` | mixnet | That this person asks about this gift |
| Visitor's browser | Is this payment really on Zcash? | `zcash-testnet.chainsafe.dev` | mixnet | The same, on the Zcash side |
| Visitor's browser | Send the proof for a giver's pass | `hatful.pages.dev` | mixnet | Which network address belongs to the new pass |
| House wallet | Read blocks and send practice gifts | `testnet.zec.rocks:443` | mixnet | Which network address sent a gift |
| Visitor's browser | Load the page, its news and the public block list | `hatful.pages.dev` | **direct** | Only that somebody opened the page. See part 6 |
| Keeper and browser | The tunnel's own two connections | `validator.nymtech.net` and an entry gateway | **direct** | Only that somebody uses Nym. See part 6 |

## 2. The keeper's own record

From 2026-12-25 18:38 UTC to 2026-12-25 19:12 UTC, over 5 starts of the program. No call failed.

| Host | Call | What for | Calls | Middle time |
|---|---|---|---|---|
| `hatful.pages.dev` | `/keeper` | bring the news to the public page and take its jobs | 102 | 1,037 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_call` | read the contracts | 91 | 1,664 ms |
| `zcash-testnet.chainsafe.dev` | `GetLatestBlock` | ask for the newest Zcash block | 87 | 771 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_blockNumber` | ask for the newest block | 69 | 689 ms |
| `zcash-testnet.chainsafe.dev` | `GetBlockRange` | read the new Zcash blocks | 44 | 797 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getTransactionReceipt` | wait for a transaction | 35 | 823 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getLogs` | read what happened in the round | 28 | 786 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_getTransactionCount` | number the next transaction | 7 | 712 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_estimateGas` | work out the fee | 7 | 1,101 ms |
| `bsc-testnet-rpc.publicnode.com` | `eth_sendRawTransaction` | send a transaction: post a count, make it final, give a pass | 7 | 727 ms |
| `zcash-testnet.chainsafe.dev` | `GetTransaction` | read one payment to a cause | 2 | 2,475 ms |

Connections around the mixnet in all that time: **0**.

## 3. The address, seen from outside

An echo service (https://api.ipify.org) tells each caller which network address it sees.

| Who asks | Through the mixnet | Direct |
|---|---|---|
| Keeper | 91.201.65.36 | 203.0.113.7 (a stand in: the real address is never written down) |
| Visitor's browser | 213.199.50.73 | 203.0.113.7 (a stand in: the real address is never written down) |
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
| `hatful.pages.dev`, the page itself | 33 |
| `validator.nymtech.net`, the list of mixnet nodes | 14 |
| A Nym entry gateway, the tunnel itself | 2 |
| `content-autofill.googleapis.com`. Chrome's own helper for form fields. The browser asks it, not the page | 2 |
| `bsc-testnet-rpc.publicnode.com` | 0 |
| `zcash-testnet.chainsafe.dev` | 0 |
| Control: one direct call from the page, on purpose | refused by the browser |

In the same visit the page asked 5 private questions through the mixnet (`zcash-testnet.chainsafe.dev`, `bsc-testnet-rpc.publicnode.com`). It counted the whole round again. The direct comparison in part 5 came from an empty page, so it is not in this list.

**The house wallet fails closed.** It is a wallet server in its own right, so it goes through Nym's SOCKS proxy client. With a proxy address where nothing listens, it does not start to talk directly: it stops. Checked on 2026-12-25 with `scripts/zcash/nym-proxy-check.sh`.

## 5. Latency

The middle of 3 runs, in the same minute, from the same computer.

| Flow | Mixnet | Direct |
|---|---|---|
| Keeper. BNB Chain: read the round contract | 824 ms | 73 ms |
| Keeper. BNB Chain: read what happened in the round | 658 ms | 82 ms |
| Keeper. BNB Chain: send a signed transaction (one that the chain already has) | 842 ms | 72 ms |
| Keeper. Zcash: ask for the newest block | 701 ms | 239 ms |
| Keeper. Zcash: read 20 blocks | 1,408 ms | 109 ms |
| Keeper. Zcash: read one payment to a cause | 2,612 ms | 110 ms |
| Visitor's browser. BNB Chain: read the round contract | 1,064 ms | 133 ms |
| House wallet. Zcash: ask for the newest block (with its start) | 7,128 ms | 432 ms |

The tunnel opens once for each start: 6,018 ms for the keeper, 12,313 ms in the browser.

Nobody waits for the keeper: it counts beside a Zcash chain that makes a block about every 25 seconds. A visitor waits for the tunnel and for the first answer (12.7 seconds here, because the connection opens inside the mixnet too). After that an answer takes about 1.1 seconds.

## 6. What stays outside the mixnet, and why

| Flow | Why it is direct |
|---|---|
| The tunnel's own connections | The client must reach the mixnet first. The gateway sees who connects, not what is asked or where it goes. |
| The page, its news and the public block list | Every visitor loads the same files, and the list holds every block of the round. So loading it says nothing about any gift. It is also the one big load: 1.4 seconds for 20 blocks through the mixnet, 0.1 seconds direct (part 5), and a round has thousands of blocks. |
| The giver's own wallet | NoirWallet or any other Zcash wallet sends the gift by itself. Our page never sees that traffic, so it cannot route it. A giver can send it through NymVPN or Tor. |
| The house wallet server on 127.0.0.1 | It never leaves this computer. |
| The comparison in parts 3 and 5, and the controls in part 4 | Direct on purpose, after the work, to compare. |

## 7. Limits of these checks

- The keeper check sees new connections. It does not see UDP, and not a tunnel connection that is used again.
- The browser check reads the browser's own log. A browser extension could still talk by itself.
- The mixnet hides who asks. It does not hide a transaction that is on BNB Chain: that is public by design.

Overall: **PASS**
