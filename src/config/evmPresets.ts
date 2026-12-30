import type { EvmChainId, EvmChainSettings } from "./chains.js";

export interface EvmPreset extends EvmChainSettings {
  usdc: string;
}

/** Offered by setup and off until chosen. Each USDC contract's decimals were read on chain on 2026-12-30. */
export const EVM_PRESETS: Readonly<Record<EvmChainId, EvmPreset>> = {
  "eip155:137": {
    name: "Polygon",
    native: "POL",
    priceId: "polygon-ecosystem-token",
    usdc: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
    usdcDecimals: 6,
  },
  "eip155:56": {
    name: "BNB Chain",
    native: "BNB",
    priceId: "binancecoin",
    usdc: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    usdcDecimals: 18,
  },
  "eip155:43114": {
    name: "Avalanche",
    native: "AVAX",
    priceId: "avalanche-2",
    usdc: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
    usdcDecimals: 6,
  },
  "eip155:130": {
    name: "Unichain",
    native: "ETH",
    priceId: "ethereum",
    usdc: "0x078d782b760474a361dda0af3839290b0ef57ad6",
    usdcDecimals: 6,
  },
  "eip155:59144": {
    name: "Linea",
    native: "ETH",
    priceId: "ethereum",
    usdc: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
    usdcDecimals: 6,
  },
};
