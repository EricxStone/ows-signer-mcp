export type Family = "evm" | "solana" | "xrpl" | "stellar";
export const FAMILIES: readonly Family[] = ["evm", "solana", "xrpl", "stellar"];

export type EvmChainId = `eip155:${number}`;
export type ChainId = EvmChainId | "solana:mainnet" | "xrpl:mainnet" | "stellar:mainnet";
export const EVM_CHAIN_ID = /^eip155:[1-9]\d{0,14}$/;

export interface Chain {
  id: ChainId;
  family: Family;
  name: string;
  /** Chain id as OWS spells it. */
  owsId: string;
  /** priceId is CoinGecko's name for the coin. */
  native: { symbol: string; decimals: number; priceId: string };
  usdcDecimals: number;
  evmChainId?: bigint;
}

const SOLANA_OWS_ID = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const EVM_DECIMALS = 18;
export const USDC_DECIMALS = 6;

export interface EvmChainSettings {
  name: string;
  native: string;
  priceId: string;
  usdcDecimals: number;
}

export const evmChain = (id: EvmChainId, { name, native, priceId, usdcDecimals }: EvmChainSettings): Chain => ({
  id,
  family: "evm",
  name,
  owsId: id,
  native: { symbol: native, decimals: EVM_DECIMALS, priceId },
  usdcDecimals,
  evmChainId: BigInt(id.slice("eip155:".length)),
});

const etherChain = (id: EvmChainId, name: string): Chain =>
  evmChain(id, { name, native: "ETH", priceId: "ethereum", usdcDecimals: USDC_DECIMALS });

/** Built in. The rules file can add EVM chains, and Stellar is used only when the file has it. */
export const CHAINS: readonly Chain[] = [
  etherChain("eip155:1", "Ethereum"),
  etherChain("eip155:10", "Optimism"),
  etherChain("eip155:8453", "Base"),
  etherChain("eip155:42161", "Arbitrum One"),
  {
    id: "solana:mainnet",
    family: "solana",
    name: "Solana",
    owsId: SOLANA_OWS_ID,
    native: { symbol: "SOL", decimals: 9, priceId: "solana" },
    usdcDecimals: USDC_DECIMALS,
  },
  {
    id: "xrpl:mainnet",
    family: "xrpl",
    name: "XRP Ledger",
    owsId: "xrpl:mainnet",
    native: { symbol: "XRP", decimals: 6, priceId: "ripple" },
    usdcDecimals: USDC_DECIMALS,
  },
  {
    id: "stellar:mainnet",
    family: "stellar",
    name: "Stellar",
    owsId: SOLANA_OWS_ID, // OWS has no Stellar account, so the Solana key signs
    native: { symbol: "XLM", decimals: 7, priceId: "stellar" },
    usdcDecimals: 7,
  },
];
