// The keeper is an agent: a program that reads, counts and posts by itself. BNB Chain has a public
// list of such programs, the identity registry of ERC-8004. The keeper's entry there says what it
// does, where to find it, and which address posts its counts. So anybody can tell a count of this
// keeper from a count of a stranger, and the entry stays the same from round to round.
//   scripts/register-agent.mjs   makes the entry
//   agentCard                    is the public card behind it. The page serves it at CARD
export const AGENT_LISTS = { 56: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', 97: '0x8004A818BFB912233c491871b3d84c89A494BD9e' };
export const LIST_ABI = [
  'function register(string agentURI) returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
];
export const CARD = '/.well-known/agent-registration.json';

/** @param chain what deployments/<network>.json holds */
export const agentCard = ({ chainId, agent }) => ({
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Hatful keeper',
  description: 'Counts hidden Zcash gifts with public counting keys, and posts each count on BNB Smart Chain with a bond. Each counted gift unlocks the same amount of match that a sponsor locked. Anyone can count again and challenge a wrong count. Every call of the keeper goes through the Nym mixnet.',
  image: agent.page + '/hat.svg',
  services: [
    { name: 'web', endpoint: agent.page + '/' },
    { name: 'round', endpoint: agent.page + '/api/round' }, // the whole state of the round, for programs
  ],
  x402Support: false,
  active: true,
  registrations: [{ agentId: agent.id, agentRegistry: `eip155:${chainId}:${agent.list}` }],
  supportedTrust: ['crypto-economic'], // a wrong count costs its poster the bond
});
