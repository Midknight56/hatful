// The organizer shares its fee coins with the poster and the sponsor, so each can pay for its own
// transactions. Run it after the organizer got more coins. Usage: node scripts/share-fees.mjs bscTestnet
import { ethers } from 'ethers';
import { loadEnv } from '../server/env.mjs';
import { networkOf, roles } from '../server/config.mjs';

loadEnv();
const net = process.argv[2] || 'bscTestnet';
const cfg = networkOf(net);
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
const r = roles(net, provider);
const have = await provider.getBalance(r.organizer.address);
if (have < ethers.parseEther('0.0002')) {
  console.log(`the organizer ${r.organizer.address} has only ${ethers.formatEther(have)}. Nothing was sent.`);
} else {
  for (const [name, who, share] of [['poster', r.poster, 50n], ['sponsor', r.sponsor, 30n]]) {
    const value = (have * share) / 100n;
    await (await r.organizer.sendTransaction({ to: who.address, value })).wait();
    console.log(`sent ${ethers.formatEther(value)} to the ${name} ${who.address}`);
  }
}
provider.destroy();
