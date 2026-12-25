// Writes the keeper into BNB Chain's public list of agents (ERC-8004), and notes the entry in
// deployments/<network>.json. A second run only brings the address of the card up to date.
// Usage: node scripts/register-agent.mjs bscTestnet https://<address of the public page>
import fs from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv } from '../server/env.mjs';
import { networkOf, providerOf, roles, root } from '../server/config.mjs';
import { AGENT_LISTS, CARD, LIST_ABI } from '../server/agent.mjs';

loadEnv();
const [net = 'bscTestnet', address = ''] = process.argv.slice(2);
const cfg = networkOf(net);
const provider = providerOf(cfg);
const { poster } = roles(net, provider); // the address that posts the counts holds the entry
const file = root(`deployments/${net}.json`);
const chain = JSON.parse(fs.readFileSync(file, 'utf8'));
const page = new URL(address || chain.agent?.page).origin;
const list = new ethers.Contract(AGENT_LISTS[cfg.chainId], LIST_ABI, poster);

if (!chain.agent) {
  const receipt = await (await list.register(page + CARD)).wait();
  const { agentId } = receipt.logs.map((l) => list.interface.parseLog(l)).find((e) => e?.name === 'Registered').args;
  chain.agent = { list: list.target, id: Number(agentId), page, tx: receipt.hash };
  console.log(`registered in ${receipt.hash} (${receipt.gasUsed} gas)`);
} else if ((await list.tokenURI(chain.agent.id)) !== page + CARD) {
  const receipt = await (await list.setAgentURI(chain.agent.id, page + CARD)).wait();
  chain.agent.page = page;
  console.log(`new card address in ${receipt.hash}`);
}
fs.writeFileSync(file, JSON.stringify(chain, null, 2) + '\n');
const wallet = await list.getAgentWallet(chain.agent.id);
console.log(`agent ${chain.agent.id} on ${cfg.label}. Its wallet ${wallet} ${wallet === poster.address ? 'posts the counts' : 'does NOT post the counts'}. Card: ${await list.tokenURI(chain.agent.id)}`);
provider.destroy();
