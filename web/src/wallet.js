// The only file that talks to the giver's own Zcash wallet. It uses the Zcash Wallet Adapter
// for NoirWallet. `npm run build:web` packs it into web/vendor/wallet.js.
//
// When a wallet connects, it hands the page the giver's addresses. Nothing here reads them,
// keeps them or sends them anywhere. A gift needs only the cause's address.
import { NoirZcashWalletAdapter } from '@rhea-finance/zcash-wallet-adapter/noir-wallet';

let adapter = null;
const wallet = (network) => (adapter ??= new NoirZcashWalletAdapter({ network, detectionTimeout: 1500 }));

/** True when NoirWallet is in this browser. */
export function hasWallet(network = 'testnet') {
  return wallet(network).detect();
}

/** Ask the wallet to send a hidden payment with a sealed note. Returns the payment number. */
export async function payHidden({ to, amount, note = '', network = 'testnet' }) {
  const noir = wallet(network);
  if (!(await noir.detect())) throw new Error('NoirWallet is not in this browser.');
  if (!noir.isConnected) await noir.connect();
  return noir.signAndSendTransaction({ to, amount, memo: note, fundingSource: 'shielded' });
}

/**
 * Ask the wallet to sign a text with its side key (the "derived" key, which is not tied to the
 * main address in public). Returns only the signature and that side key. The wallet also offers
 * the main address here. It is dropped on purpose.
 */
export async function signText(text, network = 'testnet') {
  const noir = wallet(network);
  if (!(await noir.detect())) throw new Error('NoirWallet is not in this browser.');
  if (!noir.isConnected) await noir.connect();
  const { signature, publicKey } = await noir.signMessage(text, { signingMode: 'derived' });
  return { signature, publicKey };
}
