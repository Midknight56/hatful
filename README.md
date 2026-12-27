# Hatful

![The first screen of Hatful: paper gift slips with an empty From line fall into a hat, and a locked match follows them coin by coin](docs/pictures/first-screen.png)

In 2026 the Tor Project ran a giving round for internet freedom projects. 580 people made 662 gifts, and sponsors added $174,536 on top. A public page showed every gift and the totals. People with Zcash had asked to give in private. But the page could only count gifts it could see, so the round had to take Zcash in the open. The fundraising director wrote on the Zcash forum that a public count of hidden gifts is possible, that it needs "significant engineering effort", and that the team had no capacity for it.

Sources: [Tor Project, results of the round](https://blog.torproject.org/funding-internet-freedom-together/) and [the round's thread on the Zcash forum](https://forum.zcashcommunity.com/t/grant-proposal-using-zcash-in-an-internet-freedom-crowdfunding-campaign/55538).

## What Hatful is

**Give in secret. Anyone can count the total. A locked match doubles it.**

Hatful is that page. It is for people who raise money for a cause, and it joins Zcash, BNB Chain and the Nym mixnet.

1. **A sponsor locks a match** for one cause in a contract on BNB Chain. It is locked money, not a promise.
2. **A giver pays hidden ZEC** on Zcash, with NoirWallet through the Zcash Wallet Adapter, or with any Zcash wallet. The gift has no name on it.
3. **Anyone counts.** The cause publishes a counting key. It adds up the gifts, and it cannot spend them.
4. **Each counted gift unlocks the same amount of match,** as long as the sponsor's money lasts and the cause leaves the gifts in its wallet during the round. The contract pays it to the cause. The rest goes back to the sponsor.
5. **The giver can prove it.** A zero knowledge proof says "one of these gifts is mine", and a contract on BNB Chain gives a pass for it. The pass does not say which gift.

ZEC stays native on Zcash. No bridge and no keeper holds anyone's coins.

**Open it: https://hatful.pages.dev** You need no wallet. Press "Give", then "Drop a practice gift". A real hidden payment goes out on the Zcash practice network, and you can watch it until BNB Chain counts it.

![Three causes of a round. Each card shows the ZEC given, the number of gifts, 0 names, the match on BNB Chain and the gift slips](docs/pictures/round.png)

## Judging criteria at a glance

### Shielded Labs x NoirWallet, Bringing ZEC to BNB Chain

**Functionality.** The whole flow runs on a public page: a hidden ZEC gift, a count on BNB Chain, the match paid, a pass for the giver. On 25 Dec 2026 the real NoirWallet sent a gift through the page in 24 seconds. Its count was on BNB Chain less than a minute later, and the match was paid about two minutes after that. Every payment and transaction number is in [Proof](#proof). Check it: [`contracts/Hatful.sol`](contracts/Hatful.sol), [`server/keeper.mjs`](server/keeper.mjs), [`e2e/noir-real.mjs`](e2e/noir-real.mjs).

**ZEC adoption.** ZEC gets a use that it did not have: hidden gifts that a fundraiser can still count in public. That is what the round above needed. Check it: [`web/src/wallet.js`](web/src/wallet.js), [`counter/src/lib.rs`](counter/src/lib.rs).

**BNB Chain value.** Hidden ZEC cannot be locked by a rule. BNB Chain can lock money and pay it by a rule that everyone can read. So sponsors bring their match to BNB Chain, in a BEP-20 token of their choice, the ZEC token on BNB Chain included. The token needs 8 to 24 decimals and may take no fee of its own. Each count and each pass is a BNB Chain transaction. The contract also checks a text signed by a Zcash wallet, so a cause can move its payout to a new address and pay no BNB fee for it. On the live round one cause, Books for a school, has this switched on. Check it: [`contracts/lib/ZcashMessage.sol`](contracts/lib/ZcashMessage.sol), [`contracts/GiverPass.sol`](contracts/GiverPass.sol).

**User experience.** A giver picks one of three sizes and approves in the wallet. The gift slip changes from "sent" to "in a Zcash block" to "counted on BNB Chain" by itself. The page, the give box and the count are measured on six sizes, from 360 x 740 to 1920 x 1080. Check it: [`web/app.js`](web/app.js), [`e2e/run.mjs`](e2e/run.mjs).

**Adoption potential.** A named organizer asked for this in public, and said that future rounds will look at it again. A round is cheap. At the fee price of BNB Chain's main network on 25 Dec 2026 (0.05 gwei), all contracts of a round cost about 0.00054 BNB. One count, posted and made final, costs about 0.000017 BNB. Any cause can run a round without us, because the count needs only public data.

### Nym, Network Privacy for Wallets, Apps and Agents

**Network flow coverage (30%).** Seven flows go through the Nym mixnet: everything the keeper asks or sends (BNB Chain, Zcash, the public page), every private question and every job of a visitor (questions to BNB Chain and Zcash, practice gifts, passes), and the house wallet's link to Zcash. Two stay on the clearnet, each with its reason: the page with its news and the public block list, which are the same for everybody, and the tunnel's own connections. A wallet uses its own network, and we cannot change that. Check it: [`docs/ROUTING-REPORT.md`](docs/ROUTING-REPORT.md), [`web/src/tunnel.js`](web/src/tunnel.js), [`server/mixnet.mjs`](server/mixnet.mjs).

**Routing report (25%).** One command makes the report from the live page: the address that an echo service sees, a bypass check with a control that must be caught, and times for the flows both ways. A second script measures the link of the house wallet to Zcash, and the report takes in its result. That makes ten flows. 8 of 8 checks pass. The report also found a side door that we did not know, and we shut it. Make it again: `node scripts/routing-report.mjs bscTestnet https://hatful.pages.dev`.

**End to end functionality on BNB Chain (25%).** The keeper is an agent. It reads hidden gifts, posts counts with a bond, challenges wrong ones, makes them final and hands in passes, all on BNB Smart Chain Testnet and all through the mixnet. Before each round of work the keeper looks at its own open connections. If one goes around the mixnet, it does not count and does not post. Check it: [`server/round.mjs`](server/round.mjs), [`e2e/public.mjs`](e2e/public.mjs).

**Use of the BNB stack (20%).** The match is a BEP-20 token. The giver's pass is a BEP-721 token that cannot move (ERC-5192). The keeper is agent 3450 in BNB Chain's public list of agents (ERC-8004), and the list names the wallet that posts the counts. BNB Chain's built in curve checks verify the zero knowledge proof and the Zcash signature. Check it: [`server/agent.mjs`](server/agent.mjs), [`scripts/recount.mjs`](scripts/recount.mjs).

## Try it

On the page, with no wallet: give a practice gift, lock a match, press "Count the round in my browser", and ask for your pass when the gift is counted.

With NoirWallet: switch on Testnet Mode, take [free practice ZEC](https://faucet.testnet.valargroup.dev), press "Give" and "Pay with NoirWallet".

On your own computer, with Node 22.17 or newer (on version 24: 24.2 or newer):

```bash
npm install
npm run demo
```

That runs a whole round on http://localhost:4880, with a local test chain and invented Zcash gifts, and the page says so. `npm run demo -- zcash` reads the real Zcash practice network. [`docs/RUN.md`](docs/RUN.md) has every step up to your own round on the BNB practice network and your own public page.

Count the live round again, with no key and no trust in us:

```bash
npx hardhat compile
node scripts/recount.mjs bscTestnet
```

## Proof

Everything here is on public practice networks. `node scripts/check-proof.mjs` asks both chains for every number in this table.

| What | Where to look |
|---|---|
| The round: locked matches and counts | contract [`0x9c97B57Ff4d72cd38A49a52D2D89096b1E09BD5C`](https://testnet.bscscan.com/address/0x9c97B57Ff4d72cd38A49a52D2D89096b1E09BD5C) |
| The giver's pass | contract [`0x5be55202450B9e3b70ECcD9DF2B28e7f19Cf1800`](https://testnet.bscscan.com/address/0x5be55202450B9e3b70ECcD9DF2B28e7f19Cf1800) |
| The match token (practice) and the proof checker (Semaphore) | contracts [`0x061Fdd60b44AfEFb0FbB99fEE97626B660C90Ae1`](https://testnet.bscscan.com/address/0x061Fdd60b44AfEFb0FbB99fEE97626B660C90Ae1) and [`0x4A4ACA74Ecf18d3B3ea2Cd9636E082C3691B9Ab8`](https://testnet.bscscan.com/address/0x4A4ACA74Ecf18d3B3ea2Cd9636E082C3691B9Ab8) |
| A hidden gift from the real NoirWallet, through the public page | Zcash payment [`7697a667864efa25e0947dbf1e9ba7e27dce0957eb01d1670e4a1e11b53283ed`](https://testnet.cipherscan.app/tx/7697a667864efa25e0947dbf1e9ba7e27dce0957eb01d1670e4a1e11b53283ed) |
| The count with that gift | [`0xb73a40635eb3cff28421565dd042464c5a2fe58d361b777439bbe92c1d673293`](https://testnet.bscscan.com/tx/0xb73a40635eb3cff28421565dd042464c5a2fe58d361b777439bbe92c1d673293) |
| The count made final, and the match paid | [`0x829b524053b283604fe19f4d4358c4a2724d3eb8d90af46a1a0e3f438d9be356`](https://testnet.bscscan.com/tx/0x829b524053b283604fe19f4d4358c4a2724d3eb8d90af46a1a0e3f438d9be356) |
| A giver's pass, asked for in the same browser | [`0xed6803f8e85af096ad4c323d6f741328a50a76af24bf74a95a12f3c559e0b1b2`](https://testnet.bscscan.com/tx/0xed6803f8e85af096ad4c323d6f741328a50a76af24bf74a95a12f3c559e0b1b2) |
| A gift with no wallet, from the page's own button | Zcash payment [`cf532c96663b2231b209f2cf93aeef514ef23ad9d085548e95903764ab0c6fb5`](https://testnet.cipherscan.app/tx/cf532c96663b2231b209f2cf93aeef514ef23ad9d085548e95903764ab0c6fb5) |
| A match locked by a sponsor | [`0x0ca88ba5d762ae6085eb4e77525f87c4afd97a14f5ebce1ee81669055a1ee8e7`](https://testnet.bscscan.com/tx/0x0ca88ba5d762ae6085eb4e77525f87c4afd97a14f5ebce1ee81669055a1ee8e7) |
| A match locked from the real NoirWallet, on its BNB side | [`0x0f5f65377b27d3e7af45ead365ac78ad8b5466002605bf55fbe3bb9f8611c156`](https://testnet.bscscan.com/tx/0x0f5f65377b27d3e7af45ead365ac78ad8b5466002605bf55fbe3bb9f8611c156) |
| A wrong count, posted on purpose: it said 9 gifts where there were none | [`0x7f934471591cc2cff3ccf945eca9f64c27c7980a75f9c4e82db355b37336d777`](https://testnet.bscscan.com/tx/0x7f934471591cc2cff3ccf945eca9f64c27c7980a75f9c4e82db355b37336d777) |
| The same count, thrown out 64 seconds later. Its poster lost the bond | [`0xa886d3acfbbc9e11d289cc78542005f7b75411160f9e15e06ed89035b5797673`](https://testnet.bscscan.com/tx/0xa886d3acfbbc9e11d289cc78542005f7b75411160f9e15e06ed89035b5797673) |
| The keeper's entry in the public list of agents | [`0x3191fff577f4a4ea000ddbe131a5c576518d8b0b5ad75f09c889e07a5952fbcc`](https://testnet.bscscan.com/tx/0x3191fff577f4a4ea000ddbe131a5c576518d8b0b5ad75f09c889e07a5952fbcc) |
| A payout moved by the signature of the real NoirWallet, on our first round of 21 Dec 2026 | [`0x67d9fee1a2190484f110e40c7c3dce1993e90ac8c302487bf028af2c8df07313`](https://testnet.bscscan.com/tx/0x67d9fee1a2190484f110e40c7c3dce1993e90ac8c302487bf028af2c8df07313) |

**A second opinion.** Our counter is our own program. So we asked another one, written by other people: the Zcash wallet server `zecd`. It gave the same answer in 21 of 21 counts: [`docs/second-opinion.json`](docs/second-opinion.json).

## Who can see what

| Who looks | What they see | What they do not see |
|---|---|---|
| Anybody, with the public counting key | The amount and the block of each gift, and a random number in its sealed note | Who sent it. The key shows no sender |
| A reader of BNB Chain | How many gifts, their sum, a fingerprint of the list, the match paid | Which gift belongs to which pass |
| The public servers of BNB Chain and Zcash | A question from a mixnet exit | The network address of the person who asks |
| The host of our page | Which network address loaded the page, as on every website, and jobs that come from a mixnet exit | Which visitor a job belongs to. When only one person is on the page, a guess by time is easy |
| The Nym entry gateway | That your network address uses Nym | What you ask, and where it goes |
| The cause | What anybody sees | Who gave |

**What still shows, on purpose.** The amount and the time of every gift are public. That is the price of a public count, so gifts come in three fixed sizes. A pass hides a giver among the givers of the same cause, so it is wise to wait for more gifts.

## How the count stays honest

- Anyone may post a count, with a bond. Anyone may challenge it, with the same bond. The loser pays the winner.
- Three named counters settle a challenge, and two must agree. In this practice round we hold their keys. In a real round they are people from outside.
- The match follows the balance a cause was seen to hold. A coin that goes out and comes back unlocks nothing new.
- Every visitor can count the round again in the browser, from the Zcash blocks themselves. The page then asks BNB Chain and an independent Zcash server if they say the same.
- **What it cannot do:** a cause can give to itself, and nobody can see that. The count proves that gifts arrived, not who sent them. So a sponsor should lock a match only for a cause it trusts.

## How it is built

| Piece | Made with | Where |
|---|---|---|
| Match contract and pass contract | Solidity, OpenZeppelin, Semaphore version 4, Hardhat | [`contracts/`](contracts) |
| Counter: opens hidden gifts with the counting key. One file of 0.6 MB for the browser and the keeper | Rust, the Zcash project's `orchard` library, WebAssembly | [`counter/`](counter) |
| Gifts, signatures, wallet | Zcash Wallet Adapter, NoirWallet | [`web/src/wallet.js`](web/src/wallet.js) |
| Private questions | Nym `mix-fetch` in the browser and the keeper, Nym's SOCKS client for the house wallet | [`web/src/tunnel.js`](web/src/tunnel.js), [`server/mixnet.mjs`](server/mixnet.mjs) |
| Proof for a pass, made in the browser | Semaphore, snarkjs | [`count/passes.mjs`](count/passes.mjs) |
| Keeper | Node.js, ethers | [`server/`](server) |
| Public page and its desk | Cloudflare Pages, one Worker, one Durable Object | [`relay/`](relay) |
| Practice wallets, second opinion | `zecd` | [`scripts/zcash/`](scripts/zcash) |

## The checks

`npm test` runs 39 contract and keeper tests and 43 counting tests. `npm run e2e` runs 59 checks in a hidden browser: the page with invented gifts, the count of real recorded Zcash blocks with a server that lies, and the public page with its desk. It needs a Chromium: it finds the one of Playwright, or set `CHROME_PATH`. `npm run test:counter` runs the 4 tests of the counter, and it needs Rust.

## Nine pictures

An ordinary gift on BNB Chain. Everyone can read which wallet gave it, when, and how much.

![An ordinary gift on BNB Chain. Everyone can read which wallet gave it, when, and how much.](docs/pictures/01-open-gift.jpg)

A gift through Hatful in a public Zcash explorer. It shows a payment, but no sender and no amount.

![A gift through Hatful in a public Zcash explorer. It shows a payment, but no sender and no amount.](docs/pictures/02-hidden-gift.jpg)

The first screen of Hatful. Gifts with an empty From line fall into the hat, and a locked match follows.

![The first screen of Hatful. Gifts with an empty From line fall into the hat, and a locked match follows.](docs/pictures/03-hatful.jpg)

The true story behind it: the 2026 round of the Tor Project, with its numbers and its sources.

![The true story behind it: the 2026 round of the Tor Project, with its numbers and its sources.](docs/pictures/04-the-true-story.jpg)

Three causes. A sponsor has locked a match for the well, and part of it is paid already.

![Three causes. A sponsor has locked a match for the well, and part of it is paid already.](docs/pictures/05-sponsor-locks-a-match.jpg)

A giver picks one of three sizes, and NoirWallet asks once before it sends the hidden payment.

![A giver picks one of three sizes, and NoirWallet asks once before it sends the hidden payment.](docs/pictures/06-give-from-the-wallet.jpg)

Your own browser counts the round again. Beside it: a second program gives the same answer, 21 of 21 times.

![Your own browser counts the round again. Beside it: a second program gives the same answer, 21 of 21 times.](docs/pictures/07-counted-in-the-browser.jpg)

A pass on BNB Chain proves that you gave. It does not say which of the gifts was yours.

![A pass on BNB Chain proves that you gave. It does not say which of the gifts was yours.](docs/pictures/08-a-pass-with-no-name.jpg)

Give in secret, count in public: hidden gifts on Zcash, counted and matched on BNB Chain.

![Give in secret, count in public: hidden gifts on Zcash, counted and matched on BNB Chain.](docs/pictures/09-end-card.jpg)

## What is not there yet

- It runs on practice networks. For real money the contracts need an audit, and the three counters must be people from outside.
- A pass needs a gift with our note in it. The page and NoirWallet write it by themselves. From another wallet you copy one line.
- The first private answer takes about 20 seconds when you press at once, because the tunnel opens first. After that an answer takes about one second.

## Licence

MIT, see [`LICENSE`](LICENSE). The page also loads `snarkjs` as its own unchanged file under GPL 3.0, with its licence beside it. The proof files in `web/pass` come from the Semaphore project (MIT). The poster letters are cut from the font Alfa Slab One (SIL Open Font License, `web/show-LICENCE.txt`). The drawings are our own.
