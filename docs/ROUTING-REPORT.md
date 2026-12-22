# Routing report: the Hatful keeper on BNB Smart Chain Testnet

Made by `node scripts/routing-report.mjs bscTestnet` on 2026-12-22. Node v24.19.0. The tunnel was ready after 7472 ms.
The keeper is the program that counts gifts and posts the count on BNB Chain. This report covers its calls to BNB Chain. It only read: no transaction was sent.

## 1. Outbound flows

| Flow | Route | Reason for clearnet |
|---|---|---|
| ethers eth_blockNumber: the keeper reads the newest block | mixnet | |
| ethers eth_getBalance: the poster checks its fee coins | mixnet | |
| ethers eth_gasPrice: the poster reads the fee price | mixnet | |
| ethers eth_getCode: the keeper looks for the round contract | mixnet | |
| The source address question to an echo service (https://api.ipify.org) | mixnet | |
| The Nym topology service and the entry gateway | clearnet | The tunnel itself: the client must reach the mixnet first. The gateway sees this address, not the destinations. |
| The local wallet server that holds the public counting keys (127.0.0.1) | local | It never leaves this computer. |
| The wallet server's link to the Zcash light server (`testnet.zec.rocks:443`), where it reads the gifts | mixnet | Through Nym's SOCKS proxy client. See part 5. |
| One direct request to the chain, on purpose | clearnet | The control for part 3. |
| The direct baseline for part 2 and part 4 | clearnet | Made on purpose, after the app's work, to compare. |

## 2. Source address seen by an echo service (https://api.ipify.org)

| Path | Address |
|---|---|
| Mixnet | 13.140.190.165 |
| Direct | 203.0.113.7 (a stand in: the real address is not written down) |

Result: PASS, the two addresses differ

## 3. Bypass check

Mechanism: the `net.client.socket` channel of Node.js. It reports every new TCP connection of this program. After the tunnel is up, a connection to any host that is not a tunnel host is a bypass.

| Host | Connections |
|---|---|
| validator.nymtech.net:443 (setup) | 3 |
| entry gateway:9001 (setup) | 2 |

Result: PASS, no new TCP connection to a host other than the tunnel hosts while the keeper did its work
Control: one direct request to `bsc-testnet-rpc.publicnode.com` was made on purpose after the work. The check caught it.
Limits: the tunnel hosts are allowed after setup. Sockets that are used again, UDP and other threads do not show. The check finds a bypass, it does not stop it, so a run with a bypass fails.

## 4. Latency (median of 3 runs)

| Flow | Mixnet ms | Direct ms |
|---|---|---|
| ethers eth_blockNumber: the keeper reads the newest block | 728 | 75 |
| ethers eth_getBalance: the poster checks its fee coins | 503 | 73 |
| ethers eth_gasPrice: the poster reads the fee price | 891 | 86 |
| ethers eth_getCode: the keeper looks for the round contract | 1043 | 69 |

Tunnel setup: 7472 ms, once for each start of the program. The first call to the chain after setup took 8815 ms.

## 5. The Zcash side: a hidden pool client that protects its network data

The keeper reads the gifts from a wallet server that holds only public counting keys. That wallet server is started with `--proxy`, so its link to the Zcash light server goes through Nym's SOCKS proxy client. Checked on 2026-12-22 with `scripts/zcash/nym-proxy-check.sh`.

| Check | Result |
|---|---|
| Newest Zcash block through the mixnet, and direct | 4770969 and 4770969 |
| Time for that question through the mixnet, and direct | 4998 ms and 417 ms |
| Address an echo service saw through the proxy | 185.191.239.157 (it differs from the direct address: yes) |
| With a proxy address where nothing listens, the wallet server fails and does not go direct | yes |

Overall: PASS
