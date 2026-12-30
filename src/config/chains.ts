export type Family = "evm" | "solana" | "xrpl";
export const FAMILIES: readonly Family[] = ["evm", "solana", "xrpl"];

export const CHAIN_IDS = [
  "eip155:1",
  "eip155:10",
  "eip155:8453",
  "eip155:42161",
  "solana:mainnet",
  "xrpl:mainnet",
] as const;
export type ChainId = (typeof CHAIN_IDS)[number];
export type NativeAsset = "ETH" | "SOL" | "XRP";

export interface Chain {
  id: ChainId;
  family: Family;
  name: string;
  /** Chain id as OWS spells it. */
  owsId: string;
  native: { symbol: NativeAsset; decimals: number };
  evmChainId?: bigint;
}

const evm = (id: ChainId, name: string, evmChainId: bigint): Chain => ({
  id,
  family: "evm",
  name,
  owsId: id,
  native: { symbol: "ETH", decimals: 18 },
  evmChainId,
});

export const CHAINS: readonly Chain[] = [
  evm("eip155:1", "Ethereum", 1n),
  evm("eip155:10", "Optimism", 10n),
  evm("eip155:8453", "Base", 8453n),
  evm("eip155:42161", "Arbitrum One", 42161n),
  {
    id: "solana:mainnet",
    family: "solana",
    name: "Solana",
    owsId: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    native: { symbol: "SOL", decimals: 9 },
  },
  {
    id: "xrpl:mainnet",
    family: "xrpl",
    name: "XRP Ledger",
    owsId: "xrpl:mainnet",
    native: { symbol: "XRP", decimals: 6 },
  },
];

export const EVM_CHAIN_IDS = CHAINS.filter((chain) => chain.family === "evm").map((chain) => chain.id);
export const USDC_DECIMALS = 6;

export function chainById(id: ChainId): Chain {
  const chain = CHAINS.find((candidate) => candidate.id === id);
  if (!chain) throw new Error(`Unsupported chain ${id}`);
  return chain;
}
