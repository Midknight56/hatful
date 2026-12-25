// The only file that talks to the visitor's own BNB Chain wallet: NoirWallet's BNB side, or any
// other wallet that the browser offers. `npm run build:web` packs it into web/vendor/chain.js.
import { BrowserProvider, Contract } from 'ethers';

const HATFUL = [
  'function lockMatch(uint32 causeId, uint128 amount)',
  'function refund(uint32 causeId)',
  'function contributed(uint32 causeId, address sponsor) view returns (uint128)',
  'function refunded(uint32 causeId, address sponsor) view returns (bool)',
];
const TOKEN = [
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
];

const injected = () => globalThis.noirwallet?.ethereum ?? globalThis.ethereum ?? null;

/** True when a BNB Chain wallet is in this browser. */
export const hasChainWallet = () => injected() !== null;

async function signerOn(chain) {
  const eth = injected();
  if (!eth) throw new Error('No BNB Chain wallet is in this browser.');
  await eth.request({ method: 'eth_requestAccounts' });
  const want = '0x' + Number(chain.chainId).toString(16);
  if (String(await eth.request({ method: 'eth_chainId' })).toLowerCase() !== want) {
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] });
    } catch (e) {
      if (e?.code !== 4902) throw e; // 4902: the wallet does not know this chain yet
      await eth.request({ method: 'wallet_addEthereumChain', params: [{
        chainId: want, chainName: chain.name, rpcUrls: [chain.rpc],
        nativeCurrency: { name: chain.coin, symbol: chain.coin, decimals: 18 },
        ...(chain.explorer ? { blockExplorerUrls: [chain.explorer] } : {}),
      }] });
    }
  }
  return new BrowserProvider(eth, Number(chain.chainId)).getSigner();
}

/** A sponsor locks a match from their own wallet. `say` gets a plain line before each step. */
export async function lockMatchFromWallet({ chain, hatful, token, causeId, units, say = () => {} }) {
  const signer = await signerOn(chain);
  const me = await signer.getAddress();
  const coin = new Contract(token, TOKEN, signer);
  const round = new Contract(hatful, HATFUL, signer);
  const amount = BigInt(units);
  if (chain.practice && (await coin.balanceOf(me)) < amount) {
    say('Your wallet asks to take free practice match tokens.');
    await (await coin.mint(me, amount)).wait();
  }
  if ((await coin.allowance(me, hatful)) < amount) {
    say('Your wallet asks to let the contract take the match.');
    await (await coin.approve(hatful, amount)).wait();
  }
  say('Your wallet asks to lock the match.');
  const receipt = await (await round.lockMatch(causeId, amount)).wait();
  return { tx: receipt.hash, sponsor: me };
}

/** After the round, a sponsor takes back the match that no gift unlocked. */
export async function takeBack({ chain, hatful, causeId }) {
  const signer = await signerOn(chain);
  const me = await signer.getAddress();
  const round = new Contract(hatful, HATFUL, signer);
  if ((await round.contributed(causeId, me)) === 0n) throw new Error('This wallet locked no match for this cause.');
  if (await round.refunded(causeId, me)) throw new Error('This wallet already took its match back.');
  const before = await new Contract(await roundToken(round, hatful, signer), TOKEN, signer).balanceOf(me).catch(() => null);
  const receipt = await (await round.refund(causeId)).wait();
  return { tx: receipt.hash, sponsor: me, before };
}

async function roundToken(round, hatful, signer) {
  return new Contract(hatful, ['function matchToken() view returns (address)'], signer).matchToken();
}
