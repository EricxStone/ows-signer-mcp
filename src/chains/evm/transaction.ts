import { Transaction } from "ethers";
import type { DecodeContext, Decoded, Decoder } from "../../policy/action.js";
import type { SignedOutput } from "../../requests/types.js";
import { SignatureMismatchError, type RawSignature } from "../../signer/ows.js";
import { classifyCall } from "./calls.js";

const FIRST_LEGACY_BYTE = 0xc0;
const LEGACY = 0;
const SUPPORTED_ENVELOPES = [1, 2];

function attachSignature(unsigned: string, { signature }: RawSignature, wallet: string): SignedOutput {
  if (!/^[0-9a-f]{128}0[01]$/i.test(signature)) throw new SignatureMismatchError();
  const tx = Transaction.from(unsigned);
  tx.signature = {
    r: `0x${signature.slice(0, 64)}`,
    s: `0x${signature.slice(64, 128)}`,
    yParity: signature.endsWith("1") ? 1 : 0,
  };
  const signed = Transaction.from(tx.serialized);
  if (signed.from !== wallet || signed.unsignedSerialized !== unsigned || !signed.hash) throw new SignatureMismatchError();
  return { signedTransaction: signed.serialized, transactionHash: signed.hash };
}

function parse(payload: string): Transaction | undefined {
  try {
    return Transaction.from(payload);
  } catch {
    return undefined;
  }
}

export const decodeEvmTransaction: Decoder = async (payload, { chain, rules, wallet }: DecodeContext): Promise<Decoded> => {
  const input = payload.toLowerCase();
  if (!/^0x(?:[0-9a-f]{2})+$/.test(input)) return { refuse: "undecodable" };
  const firstByte = Number.parseInt(input.slice(2, 4), 16);
  if (firstByte < FIRST_LEGACY_BYTE && !SUPPORTED_ENVELOPES.includes(firstByte)) return { refuse: "unsupported_tx_type" };

  const tx = parse(input);
  if (!tx) return { refuse: "undecodable" };
  if (tx.signature) return { refuse: "already_signed" };
  if (tx.type === LEGACY && tx.chainId === 0n) return { refuse: "missing_chain_id" };
  if (tx.chainId !== chain.evmChainId) return { refuse: "chain_mismatch" };
  if (tx.unsignedSerialized !== input) return { refuse: "not_canonical" };
  if (!tx.to) return { refuse: "contract_creation" };

  const usdc = rules.usdc.tokens[chain.id];
  const gasPrice = tx.type === 2 ? tx.maxFeePerGas : tx.gasPrice;
  if (!usdc || gasPrice === null) return { refuse: "undecodable" };
  const call = classifyCall({ to: tx.to, value: tx.value, data: tx.data }, { usdc, wallet: wallet.addresses.evm });
  const { title, counterparties, spend, warnings, details } = call;
  return {
    action: {
      title,
      counterparties,
      amountUnknown: call.amountUnknown ?? false,
      money: { spend, fee: tx.gasLimit * gasPrice },
      askReasons: [...call.askReasons, ...(tx.type === LEGACY ? ["it is a legacy (type 0) transaction"] : [])],
      warnings,
      details: [...details, ["Nonce", String(tx.nonce)]],
    },
    sign: (signer) => attachSignature(input, signer.signTransaction(chain, input), wallet.addresses.evm),
  };
};
