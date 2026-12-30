import { Asset, StrKey, type OperationRecord } from "@stellar/stellar-sdk/base";
import type { StellarToken } from "../../config/rules.js";
import type { Counterparty, Spend } from "../../policy/action.js";

const CONTROL_TYPES: readonly string[] = ["setOptions", "allowTrust", "setTrustLineFlags", "revokeSignerSponsorship"];

export interface Effect {
  title: string;
  counterparties: Counterparty[];
  spend: Spend[];
  /** True when it may move more than `spend` says. */
  unknown: boolean;
  askReasons: string[];
  warnings: string[];
  details: [string, string][];
}

const when = (condition: boolean, reason: string): string[] => (condition ? [reason] : []);

/** The SDK writes every amount with exactly seven decimals. */
function toStroops(amount: string): bigint {
  const match = /^(\d+)\.(\d{7})$/.exec(amount);
  if (!match) throw new Error("Unexpected Stellar amount");
  return BigInt(`${match[1]}${match[2]}`);
}

function spendOf(asset: Asset, amount: string, usdc: StellarToken): Spend | undefined {
  const baseUnits = toStroops(amount);
  if (asset.isNative()) return { asset: "native", baseUnits };
  return asset.getCode() === usdc.code && asset.getIssuer() === usdc.issuer ? { asset: "usdc", baseUnits } : undefined;
}

function flatten(value: unknown, path: string): [string, string][] {
  if (value === undefined || value === null) return [];
  if (value instanceof Asset) return [[path, value.toString()]];
  if (value instanceof Uint8Array) return [[path, Buffer.from(value).toString("hex") || "(empty)"]];
  if (Array.isArray(value)) {
    return value.length === 0 ? [[path, "(empty list)"]] : value.flatMap((item, index) => flatten(item, `${path}[${index}]`));
  }
  if (typeof value === "object" && Object.keys(value).length > 0 && !("toFixed" in value)) {
    return Object.entries(value).flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key));
  }
  return [[path, String(value)]];
}

type Of<T extends OperationRecord["type"]> = Extract<OperationRecord, { type: T }>;

function payment({ destination, asset, amount }: Of<"payment">, usdc: StellarToken): Effect {
  const spend = spendOf(asset, amount, usdc);
  return {
    title: spend?.asset === "usdc" ? "Transfer USDC" : spend ? "Transfer XLM" : "Stellar payment in another token",
    counterparties: [{ role: "recipient", address: destination }],
    spend: spend ? [spend] : [],
    unknown: !spend,
    askReasons: [
      ...when(!spend, "it pays in a token other than USDC"),
      ...when(spend?.asset === "usdc" && destination === usdc.issuer, "it sends USDC back to its issuer"),
    ],
    warnings: when(!spend, "The amount below is not counted"),
    details: spend ? [] : [["Asset", asset.toString()], ["Asset amount", amount]],
  };
}

function swap(operation: Of<"pathPaymentStrictSend"> | Of<"pathPaymentStrictReceive">, usdc: StellarToken): Effect {
  const sent = operation.type === "pathPaymentStrictSend" ? operation.sendAmount : operation.sendMax;
  const spend = spendOf(operation.sendAsset, sent, usdc);
  return {
    title: "Swap and send (path payment)",
    counterparties: [{ role: "recipient", address: operation.destination }],
    spend: spend ? [spend] : [],
    unknown: !spend,
    askReasons: ["swaps always ask"],
    warnings: when(!spend, "It spends a token whose amount is not counted"),
    details: flatten(operation, ""),
  };
}

function other(operation: OperationRecord): Effect {
  const { type } = operation;
  const isMerge = type === "accountMerge";
  return {
    title: `Stellar ${type}`,
    counterparties: isMerge ? [{ role: "recipient", address: operation.destination }] : [],
    spend: [],
    unknown: type !== "changeTrust",
    askReasons: [type === "changeTrust" ? "trust lines always ask" : "it is not a payment"],
    warnings: [
      ...when(isMerge, "This deletes the account and sends ALL XLM in it to the recipient"),
      ...when(CONTROL_TYPES.includes(type), "This can give someone else control of this account, or lock you out"),
      ...when(type !== "changeTrust", "Only payments are understood. Check every field below: it can do more than the amount shown"),
    ],
    details: flatten(operation, ""),
  };
}

export function readOperation(operation: OperationRecord, usdc: StellarToken, wallet: string): Effect {
  const effect = ((): Effect => {
    switch (operation.type) {
      case "payment":
        return payment(operation, usdc);
      case "createAccount":
        return {
          title: "Create a Stellar account",
          counterparties: [{ role: "recipient", address: operation.destination }],
          spend: [{ asset: "native", baseUnits: toStroops(operation.startingBalance) }],
          unknown: false,
          askReasons: ["it creates a new account"],
          warnings: [],
          details: [],
        };
      case "pathPaymentStrictSend":
      case "pathPaymentStrictReceive":
        return swap(operation, usdc);
      default:
        return other(operation);
    }
  })();
  const { source } = operation;
  return withMuxedCheck(source === undefined || source === wallet ? effect : actsFor(effect, source));
}

/** A muxed address hides a normal one, which the allowed list and the placeholder check would miss. */
function withMuxedCheck(effect: Effect): Effect {
  if (!effect.counterparties.some(({ address }) => StrKey.isValidMed25519PublicKey(address))) return effect;
  return { ...effect, askReasons: [...effect.askReasons, "the recipient is a muxed (M...) address"] };
}

function actsFor(effect: Effect, source: string): Effect {
  return {
    ...effect,
    askReasons: [...effect.askReasons, "it acts for another account"],
    details: [...effect.details, ["Acts for", source]],
  };
}

