# Hatful

In 2026 the Tor Project ran a giving round for internet freedom projects. 580 people made 662 gifts, and sponsors added $174,536 on top. Zcash Community Grants was one of the sponsors. To show a public count of every gift, the round had to take Zcash in the open. Its fundraising director wrote on the Zcash forum: "we needed to use unshielded ZEC". The same thread says: "It's clear people want this kind of privacy for donation campaigns."

Sources: [Tor Project, results of the round](https://blog.torproject.org/funding-internet-freedom-together/) and [the round's thread on the Zcash forum](https://forum.zcashcommunity.com/t/grant-proposal-using-zcash-in-an-internet-freedom-crowdfunding-campaign/55538).

## What Hatful is

**Give in secret. Anyone can count the total. A locked match doubles it.**

Hatful is a giving round for people who raise money for a cause.

1. A sponsor locks match money for one cause in a contract on BNB Chain. It is locked money, not a promise.
2. A giver pays hidden ZEC to that cause on Zcash, with NoirWallet through the Zcash Wallet Adapter, or with any Zcash wallet. The gift has no name on it.
3. The cause publishes a counting key. With it, anyone can add up the gifts. Nobody can spend them with it.
4. Each counted gift unlocks the same amount of match, and the contract pays it to the cause. What is still locked at the end goes back to the sponsor.

ZEC stays native on Zcash. No bridge and no keeper holds anyone's coins.

## Judging criteria at a glance

Track: Shielded Labs x NoirWallet, Bringing ZEC to BNB Chain.

**Functionality.** One complete flow runs from a hidden ZEC gift to a payout on a contract. A real hidden gift of 0.0005 ZEC on the Zcash practice network (payment `092776bbb98084be4cc769f347276a824464ca21f1624b7b89664f177aec76ee`, block 4,770,827) was counted, posted to the contract on the BNB practice network (round `0xf5232140614353906A269Ec69245ed53a018ED88`, count `0xb75964f9e19070c03f04e4589e83085e3078998b68751fd7b85d8438a73ee498`) and matched one for one there (payout `0x0ed11ccca6a7db8179662f16217f4ade81d6b067f0067120772d65bc5d273f53`). A second real gift came from NoirWallet through the page (payment `5a0ec0961149bfa2bf6a442c9e2da3bedabb6d69bc0dae1b659b016847f1b3cd`) and was matched the same way (payout `0xd264cc68997ef3e49b51183ed32a5eff84da6bd72548cea5749ecf83877aa02e`). 30 contract and keeper tests, 9 counting tests and 20 browser checks pass. Check it: [`contracts/Hatful.sol`](contracts/Hatful.sol), [`server/keeper.mjs`](server/keeper.mjs), [`e2e/run.mjs`](e2e/run.mjs).

**ZEC adoption.** A giver uses hidden ZEC the way it is meant to be used, and a fundraiser can still show a public total. That is the thing the round above could not do. The page pays through the Zcash Wallet Adapter for NoirWallet. Check it: [`web/src/wallet.js`](web/src/wallet.js), [`count/gifts.mjs`](count/gifts.mjs).

**BNB Chain value.** BNB Chain does the one job that hidden ZEC cannot do: it holds money and pays it by a rule that everyone can read. Sponsors bring match money to BNB Chain, and each count is a BNB Chain transaction. The contract also checks a text signed by a Zcash wallet by itself, so a cause can move its payout with no BNB and no BNB wallet. The real NoirWallet did this through the page, and again on the BNB practice network: transaction `0x67d9fee1a2190484f110e40c7c3dce1993e90ac8c302487bf028af2c8df07313`. Check it: [`contracts/lib/ZcashMessage.sol`](contracts/lib/ZcashMessage.sol).

**User experience.** A giver picks one of three sizes and approves once in the wallet. The gift shows on the page in about 30 seconds. Every screen is measured on six sizes from 360 x 740 to 1920 x 1080. Check it: [`web/`](web), [`e2e/run.mjs`](e2e/run.mjs).

**Adoption potential.** The need is written down by a named organizer, in the first section above. Any round that locks its match on BNB Chain can use it for givers who will not give in public.

Track: Nym, Network Privacy for Wallets, Apps and Agents.

**Network flow coverage.** The keeper is the agent that counts gifts and posts the count on BNB Chain. Its calls to BNB Chain go through the Nym mixnet. So does the link of its wallet server to the Zcash light server, where it reads the gifts: that makes it a hidden pool client that protects its network data. The report lists every outbound flow and gives a reason for each one that is still on the clearnet. Check it: [`docs/ROUTING-REPORT.md`](docs/ROUTING-REPORT.md), [`server/mixnet.mjs`](server/mixnet.mjs).

**Routing report.** All four parts come from one real run on the BNB practice network: the echo service saw another address through the mixnet, no call went around the tunnel, a direct call made on purpose was caught, and four flows are timed both ways (about 0.5 to 0.8 s through the mixnet, about 0.08 s direct). Make it again with `node scripts/routing-report.mjs bscTestnet`.

**End to end functionality on BNB Chain.** The same keeper runs the whole round: it posts counts, challenges wrong ones and makes them final. With `HATFUL_MIXNET=1` it stops if one call ever goes around the mixnet. The round on the BNB practice network is the next step, so this part is not shown there yet.

**Use of the BNB stack.** The round is one contract on BNB Smart Chain, read and written through its public RPC.

## Try it

```bash
npm install
npm test
npm run e2e
npm run demo
```

`npm run demo` opens the page on http://localhost:4880. The full steps are in [`docs/RUN.md`](docs/RUN.md).

## What works today

- The match contract with its rules: each cause has its own match, a count can be challenged, and sponsors get back what no gift unlocked.
- Real hidden gifts on the Zcash practice network, from NoirWallet and from a house wallet, read by a counter that holds only public counting keys.
- A giver can ask the contract if one gift is inside the accepted count.
- A cause moves its payout by signing one line of text in its Zcash wallet. The real NoirWallet signed, and the contract accepted the signature by itself.
- A cheater who posts a count that is too high loses the bond and unlocks nothing.

## What does not work yet

- The page has no public web address yet. The round on the BNB practice network has two causes so far.
- A visitor cannot yet recount the gifts inside the browser. A second server can.
- Sponsors use a house account on the page. Their own BNB wallet is next.
- Network privacy covers the keeper: its calls to BNB Chain and its link to the Zcash light server. The giver's own check on the page is not routed yet.

## Who is trusted, and what still shows

- The count: nobody. The counting keys are public, so anyone can count again. A wrong count can be challenged, and its poster loses the bond.
- A challenge is settled by three named counters. Two must agree. In a practice round we hold their keys.
- The amount and the time of every gift are public. That is the price of a public count. So gifts come in a few fixed sizes.
- A cause can give to itself, and nobody can see that. The count proves that gifts arrived, not who sent them. So a sponsor should lock a match only for a cause it trusts.
- The match follows the highest balance a cause was seen to hold. A coin that goes out and comes back unlocks nothing new.

## Licence

MIT. See [`LICENSE`](LICENSE).
