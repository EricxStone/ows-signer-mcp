import { Keypair, Networks, Transaction, type OperationRecord } from "@stellar/stellar-sdk/base";
import { TransactionEnvelope, type Transaction as RawTransaction } from "@stellar/stellar-sdk/xdr";
import type { DecodeContext, DecodedAction, Decoded, Decoder } from "../../policy/action.js";
import { spendParts } from "../../policy/money.js";
import type { SignedOutput } from "../../requests/types.js";
import { SignatureMismatchError, type RawSignature } from "../../signer/ows.js";
import { readOperation, type Effect } from "./operations.js";
import { hasOnlyValidAssetCodes, readValidity } from "./validity.js";

const NETWORK = Networks.PUBLIC;
const CONTRACT_TYPES: readonly string[] = ["invokeHostFunction", "extendFootprintTtl", "restoreFootprint"];

const when = (condition: boolean, reason: string): string[] => (condition ? [reason] : []);

function readMemo({ memo }: Transaction): [string, string][] {
  if (memo.type === "none") return [];
  const bytes = Buffer.from(memo.value ?? "");
  const isText = memo.type === "text" || memo.type === "id";
  const text = bytes.toString("utf8");
  return [[`Memo (${memo.type})`, isText && Buffer.from(text).equals(bytes) ? text : `0x${bytes.toString("hex")}`]];
}

/** Bytes that are not text look alike once shown as text, so the exact operation is shown too. */
const rawIfUnreadable = (details: readonly [string, string][], raw: RawTransaction["operations"][number] | undefined): [string, string][] =>
  raw && details.some(([, value]) => value.includes("\uFFFD")) ? [...details, ["Raw operation", raw.toXDR("hex")]] : [...details];

function describe(tx: Transaction, raw: RawTransaction, effects: readonly Effect[], { chain, now }: DecodeContext): DecodedAction {
  const spend = effects.flatMap((effect) => effect.spend);
  const validity = readValidity(raw, now);
  const steps = effects.map((effect, index): [string, string] => {
    const parts = spendParts({ spend: effect.spend, fee: 0n }, chain).map(({ amount, asset }) => `${amount} ${asset}`);
    const to = effect.counterparties.map(({ address }) => ` to ${address}`).join("");
    return [`Step ${index + 1}`, `${effect.title}${parts.length > 0 ? `, ${parts.join(" + ")}` : ""}${to}`];
  });
  return {
    title: effects.length === 1 ? (effects[0]?.title ?? "") : `Stellar transaction with ${effects.length} operations`,
    counterparties: effects.flatMap((effect) => effect.counterparties),
    ...(effects.length > 1 ? { steps } : {}),
    amountUnknown: effects.some((effect) => effect.unknown),
    money: { spend, fee: BigInt(tx.fee) },
    askReasons: [
      ...new Set(effects.flatMap((effect) => effect.askReasons)),
      ...when(effects.length > 1, "it has more than one operation"),
      ...validity.askReasons,
    ],
    warnings: [...new Set(effects.flatMap((effect) => effect.warnings))],
    details: [
      ...effects.flatMap((effect, index) =>
        rawIfUnreadable(effect.details, raw.operations[index]).map(([label, value]): [string, string] => [effects.length > 1 ? `Step ${index + 1} ${label}` : label, value]),
      ),
      ...readMemo(tx),
      ...validity.details,
      ["Sequence", tx.sequence],
    ],
  };
}

function attachSignature(payload: string, { signature }: RawSignature, wallet: string): SignedOutput {
  if (!/^[0-9a-f]{128}$/i.test(signature)) throw new SignatureMismatchError();
  const tx = new Transaction(payload, NETWORK);
  const bytes = Buffer.from(signature, "hex");
  if (!Keypair.fromPublicKey(wallet).verify(tx.hash(), bytes)) throw new SignatureMismatchError();
  tx.addSignature(wallet, bytes.toString("base64"));
  return { signedTransaction: tx.toXDR(), transactionHash: Buffer.from(tx.hash()).toString("hex") };
}

export const decodeStellarTransaction: Decoder = async (payload, context): Promise<Decoded> => {
  const { chain, rules, wallet } = context;
  const envelope = TransactionEnvelope.fromXDR(payload, "base64");
  if (envelope.toXDR("base64") !== payload) return { refuse: "not_canonical" };
  if (envelope.type !== "envelopeTypeTx") return { refuse: "unsupported_tx_type" };
  const raw = envelope.v1.tx;
  if (raw.ext.type !== "v0") return { refuse: "unsupported_field" };
  if (!hasOnlyValidAssetCodes(raw)) return { refuse: "not_canonical" };
  const tx = new Transaction(payload, NETWORK);
  if (tx.signatures.length > 0) return { refuse: "already_signed" };
  const owner = wallet.addresses.stellar;
  if (tx.source !== owner) return { refuse: "wrong_account" };
  const operations: readonly OperationRecord[] = tx.operations;
  if (operations.length === 0) return { refuse: "undecodable" };
  if (operations.some(({ type }) => CONTRACT_TYPES.includes(type))) return { refuse: "unsupported_tx_type" };
  const usdc = rules.usdc.stellar;
  if (!usdc) return { refuse: "undecodable" };

  const effects = operations.map((operation) => readOperation(operation, usdc, owner));
  return {
    action: describe(tx, raw, effects, context),
    // The hash covers the network, so the signature is good on Stellar's public network only.
    sign: (signer) => attachSignature(payload, signer.signBytes(chain, Buffer.from(tx.hash()).toString("hex")), owner),
  };
};
