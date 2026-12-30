import type { Decoders } from "../policy/action.js";
import { decodeEvmTransaction } from "./evm/transaction.js";
import { decodeTypedData } from "./evm/typedData.js";
import { decodeSolanaTransaction } from "./solana/transaction.js";
import { decodeStellarTransaction } from "./stellar/transaction.js";
import { decodeXrplTransaction } from "./xrpl/transaction.js";

export const createDecoders = (): Decoders => ({
  transaction: {
    evm: decodeEvmTransaction,
    solana: decodeSolanaTransaction,
    xrpl: decodeXrplTransaction,
    stellar: decodeStellarTransaction,
  },
  typedData: decodeTypedData,
});
