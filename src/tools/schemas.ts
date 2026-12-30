import { z } from "zod";
import { EVM_CHAIN_ID, type ChainId, type EvmChainId } from "../config/chains.js";

const MAX_PAYLOAD_CHARS = 32_768;
const DEFAULT_WAIT_SECONDS = 15;
const MAX_WAIT_SECONDS = 20;

const payload = (description: string) =>
  z.string().min(1).max(MAX_PAYLOAD_CHARS).regex(/\S/, "must not be blank").describe(description);

const evmChainId = z
  .string()
  .regex(EVM_CHAIN_ID, "must look like eip155:8453")
  .transform((value) => value as EvmChainId);
const chainId = z
  .string()
  .regex(/^(?:eip155:[1-9]\d{0,14}|solana:mainnet|xrpl:mainnet|stellar:mainnet)$/, "must be eip155:<number>, solana:mainnet, xrpl:mainnet or stellar:mainnet")
  .transform((value) => value as ChainId);

export const getAddressInput = z.strictObject({});

export const signTransactionInput = z.strictObject({
  chain: chainId,
  transaction: payload(
    "Unsigned transaction. EVM: 0x hex of the unsigned serialized transaction. " +
      "Solana: base64 of the full transaction with empty signature slots. " +
      "XRPL: binary-codec hex without SigningPubKey. " +
      "Stellar: base64 XDR of the transaction envelope without signatures.",
  ),
});

export const signTypedDataInput = z.strictObject({
  chain: evmChainId,
  typedData: payload("EIP-712 typed data as a JSON string, with types, primaryType, domain and message."),
});

export const getResultInput = z.strictObject({
  requestId: z.uuid(),
  waitSeconds: z.int().min(0).max(MAX_WAIT_SECONDS).default(DEFAULT_WAIT_SECONDS),
});
