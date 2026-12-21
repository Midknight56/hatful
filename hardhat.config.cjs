require('@nomicfoundation/hardhat-ethers');
require('@nomicfoundation/hardhat-chai-matchers');

const accounts = process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [];

module.exports = {
  solidity: {
    version: '0.8.28',
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun' },
  },
  networks: {
    hardhat: { chainId: 31337, hardfork: 'cancun' },
    localhost: { url: 'http://127.0.0.1:8545', chainId: 31337 },
    bscTestnet: { url: process.env.BSC_TESTNET_RPC || 'https://bsc-testnet-rpc.publicnode.com', chainId: 97, accounts },
  },
  mocha: { timeout: 60000 },
};
