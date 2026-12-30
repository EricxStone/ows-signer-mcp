import { decode, encode, verifySignature } from "xrpl";
import type { XrplToken } from "../../config/rules.js";
import type { DecodedAction, Decoded, Decoder, Spend } from "../../policy/action.js";
import type { SignedOutput } from "../../requests/types.js";
import { SignatureMismatchError, type RawSignature } from "../../signer/ows.js";

const USDC_SCALE = 6;
const CANONICAL_SIGNATURE_FLAG = 0x80000000;
const PARTIAL_PAYMENT_FLAG = 0x00020000;
const CONTROL_TYPES = ["SetRegularKey", "SignerListSet", "AccountSet", "DelegateSet"];
const PAYMENT_FIELDS = [
  "TransactionType",
  "Account",
  "Destination",
  "Amount",
  "Fee",
  "Sequence",
  "LastLedgerSequence",
  "Flags",
  "Memos",
];

type Fields = Record<string, unknown>;
const when = (condition: boolean, reason: string): string[] => (condition ? [reason] : []);
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const hasMptAmount = (value: unknown): boolean =>
  isObject(value) && ("mpt_issuance_id" in value || Object.values(value).some(hasMptAmount));

/** Issued amounts are decimal strings, sometimes with an exponent. Rounds up to six places. */
export function toUsdcUnits(value: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i.exec(value);
  if (!match) return undefined;
  const [, whole = "", fraction = "", exponent = "0"] = match;
  const digits = BigInt(whole + fraction);
  const shift = Number(exponent) - fraction.length + USDC_SCALE;
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  return (digits + divisor - 1n) / divisor;
}

function readAmount(amount: unknown, usdc: XrplToken): Spend | undefined {
  if (typeof amount === "string" && /^\d+$/.test(amount)) return { asset: "native", baseUnits: BigInt(amount) };
  if (!isObject(amount) || amount["currency"] !== usdc.currency || amount["issuer"] !== usdc.issuer) return undefined;
  const baseUnits = typeof amount["value"] === "string" ? toUsdcUnits(amount["value"]) : undefined;
  return baseUnits === undefined ? undefined : { asset: "usdc", baseUnits };
}

function flatten(value: unknown, path: string): [string, string][] {
  if (!isObject(value)) return [[path, String(value)]];
  return Object.entries(value).flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key));
}

const readFee = (tx: Fields): bigint | undefined =>
  typeof tx["Fee"] === "string" && /^\d+$/.test(tx["Fee"]) ? BigInt(tx["Fee"]) : undefined;

function describeOther(tx: Fields, fee: bigint | undefined): DecodedAction {
  return {
    title: `XRPL ${String(tx["TransactionType"])}`,
    counterparties: typeof tx["Destination"] === "string" ? [{ role: "recipient", address: tx["Destination"] }] : [],
    amountUnknown: true,
    money: { spend: [], fee: fee ?? 0n },
    askReasons: ["it is not a payment", ...when(fee === undefined, "it has no fee")],
    warnings: [
      ...when(tx["TransactionType"] === "AccountDelete", "This deletes the account and sends ALL XRP in it to the recipient"),
      ...when(CONTROL_TYPES.includes(String(tx["TransactionType"])), "This can give someone else control of this account, or lock you out"),
      "Only payments are understood. Check every field below: it can do more than the amount shown",
    ],
    details: flatten(tx, ""),
  };
}

function describePayment(tx: Fields, fee: bigint | undefined, usdc: XrplToken): DecodedAction {
  const spend = readAmount(tx["Amount"], usdc);
  const extra = Object.keys(tx).filter((field) => !PAYMENT_FIELDS.includes(field));
  const flags = (tx["Flags"] as number | undefined) ?? 0;
  const memos = (tx["Memos"] as unknown[] | undefined) ?? [];
  const isPartial = Math.floor(flags / PARTIAL_PAYMENT_FLAG) % 2 === 1;
  const shown = [...extra, ...(spend ? [] : ["Amount"]), "Memos"].filter((field) => field in tx);
  return {
    title: spend?.asset === "usdc" ? "Transfer USDC" : spend ? "Transfer XRP" : "XRPL payment in another token",
    counterparties: [{ role: "recipient", address: String(tx["Destination"]) }],
    amountUnknown: !spend || "SendMax" in tx,
    money: { spend: spend ? [spend] : [], fee: fee ?? 0n },
    askReasons: [
      ...when(!spend, "it pays in a token other than USDC"),
      ...extra.map((field) => `it has the field ${field}`),
      ...when(flags !== 0 && flags !== CANONICAL_SIGNATURE_FLAG, "it sets unusual flags"),
      ...when(typeof tx["LastLedgerSequence"] !== "number", "it has no LastLedgerSequence, so it would not expire"),
      ...when(memos.length > 1, "it has more than one memo"),
      ...when(fee === undefined, "it has no fee"),
    ],
    warnings: [
      ...when("SendMax" in tx, "It can spend up to SendMax, which differs from the amount shown"),
      ...when(isPartial, "Partial payment: the recipient may get less than the amount shown"),
      ...when(!spend, "The amount below is not counted"),
    ],
    details: [
      ...shown.flatMap((field) => flatten(tx[field], field)),
      ...(flags ? [["Flags", `0x${flags.toString(16)}`] as [string, string]] : []),
    ],
  };
}

function attachSignature(tx: Fields, { signature }: RawSignature, publicKey: string): SignedOutput {
  const signed = encode({ ...tx, SigningPubKey: publicKey, TxnSignature: signature.toUpperCase() } as never);
  if (!verifySignature(signed, publicKey)) throw new SignatureMismatchError();
  return { signedTransaction: signed };
}

const verifyOrMismatch = (action: () => SignedOutput): SignedOutput => {
  try {
    return action();
  } catch {
    throw new SignatureMismatchError();
  }
};

export const decodeXrplTransaction: Decoder = async (payload, { chain, rules, wallet }): Promise<Decoded> => {
  const input = payload.toUpperCase();
  if (!/^(?:[0-9A-F]{2})+$/.test(input)) return { refuse: "undecodable" };
  const tx = decode(input) as unknown as Fields;
  if ("TxnSignature" in tx || "Signers" in tx) return { refuse: "already_signed" };
  if ("SigningPubKey" in tx || "NetworkID" in tx || hasMptAmount(tx)) return { refuse: "unsupported_field" };
  if (encode(tx as never) !== input) return { refuse: "not_canonical" };
  if (typeof tx["TransactionType"] !== "string") return { refuse: "undecodable" };
  if (tx["Account"] !== wallet.addresses.xrpl) return { refuse: "wrong_account" };

  const isPayment = tx["TransactionType"] === "Payment";
  if (isPayment && typeof tx["Destination"] !== "string") return { refuse: "undecodable" };
  const fee = readFee(tx);
  return {
    action: isPayment ? describePayment(tx, fee, rules.usdc.xrpl) : describeOther(tx, fee),
    sign: (signer) => {
      const raw = signer.signTransaction(chain, input);
      return verifyOrMismatch(() => attachSignature(tx, raw, wallet.xrplPublicKey));
    },
  };
};
