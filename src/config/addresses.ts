import { isAddress as isSolanaAddress } from "@solana/kit";
import { isAddress as isEvmAddress } from "ethers";
import { isValidClassicAddress } from "xrpl";
import type { Family } from "./chains.js";

/** Zero-style addresses: they mean "not set" and are never an automatic counterparty. */
export const PLACEHOLDERS: Record<Family, string> = {
  evm: "0x0000000000000000000000000000000000000000",
  solana: "11111111111111111111111111111111",
  xrpl: "rrrrrrrrrrrrrrrrrrrrrhoLvTp",
};

const validators: Record<Family, (value: string) => boolean> = {
  evm: (value) => /^0x[0-9a-fA-F]{40}$/.test(value) && isEvmAddress(value),
  solana: isSolanaAddress,
  xrpl: isValidClassicAddress,
};

export const isValidAddress = (family: Family, value: string): boolean => validators[family](value);

/** EVM addresses compare without case; the other families are case-sensitive. */
export const normalizeAddress = (family: Family, value: string): string =>
  family === "evm" ? value.toLowerCase() : value;

export const isPlaceholder = (family: Family, value: string): boolean =>
  normalizeAddress(family, value) === PLACEHOLDERS[family];
