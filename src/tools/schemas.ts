import { z } from "zod";
import { CHAIN_IDS, EVM_CHAIN_IDS } from "../config/chains.js";

const MAX_PAYLOAD_CHARS = 32_768;
const DEFAULT_WAIT_SECONDS = 15;
const MAX_WAIT_SECONDS = 20;

const payload = (description: string) =>
  z.string().min(1).max(MAX_PAYLOAD_CHARS).regex(/\S/, "must not be blank").describe(description);

export const getAddressInput = z.strictObject({});

export const signTransactionInput = z.strictObject({
  chain: z.enum(CHAIN_IDS),
  transaction: payload(
    "Unsigned transaction. EVM: 0x hex of the unsigned serialized transaction. " +
      "Solana: base64 of the full transaction with empty signature slots. " +
      "XRPL: binary-codec hex without SigningPubKey.",
  ),
});

export const signTypedDataInput = z.strictObject({
  chain: z.enum(EVM_CHAIN_IDS),
  typedData: payload("EIP-712 typed data as a JSON string, with types, primaryType, domain and message."),
});

export const getResultInput = z.strictObject({
  requestId: z.uuid(),
  waitSeconds: z.int().min(0).max(MAX_WAIT_SECONDS).default(DEFAULT_WAIT_SECONDS),
});
