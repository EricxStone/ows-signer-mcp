import type { Chain } from "../config/chains.js";
import type { DecodedAction } from "../policy/action.js";
import { formatUnits, formatUsd, spendParts, type Cost } from "../policy/money.js";
import type { DialogText } from "./types.js";

const MAX_CHARS = 1_500;
const MAX_LINES = 30;

/** Keeps printable ASCII and single spaces, so no value can fake a line, pad one out, hide text or change its direction. */
export const escapeText = (value: string): string =>
  Array.from(value).map((char, index, chars) => {
    if (char === " " && chars[index - 1] === " ") return "\\u{20}";
    if (char === "\\") return "\\\\";
    return char >= " " && char <= "~" ? char : `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`;
  }).join("");

const usd = (value: bigint | undefined): string => (value === undefined ? "price unknown" : formatUsd(value));

function moneyLines(action: DecodedAction, chain: Chain, cost: Cost): [string, string][] {
  if (!action.money) return [];
  const known = spendParts(action.money, chain).map((part) => `${part.amount} ${part.asset}`).join(" + ");
  const amount = `${known || "none"} (${usd(cost.amount)})`;
  const fee = `${formatUnits(action.money.fee, chain.native.decimals)} ${chain.native.symbol}`;
  return [
    [action.steps ? "Total amount" : "Amount", action.amountUnknown ? `UNKNOWN. The part understood is ${amount}` : amount],
    ["Highest network fee", `${fee} (${usd(cost.fee)})`],
  ];
}

/** Returns undefined when the request is too large to show in full. */
export function renderDialog(
  action: DecodedAction,
  chain: Chain,
  cost: Cost,
  reasons: readonly string[],
): DialogText | undefined {
  const rows: (readonly [string, string])[] = [
    ["Chain", chain.name],
    ["Action", action.title],
    ...(action.steps ??
      action.counterparties.map(({ role, address }) => [role[0]?.toUpperCase() + role.slice(1), address] as const)),
    ...moneyLines(action, chain, cost),
    ...reasons.map((reason) => ["Asking because", reason] as const),
    ...action.warnings.map((warning) => ["WARNING", warning] as const),
    ...action.details,
  ];
  const lines = rows.map(([label, value]) => `${escapeText(label)}: ${escapeText(value)}`);
  const body = lines.join("\n");
  if (lines.length > MAX_LINES || body.length > MAX_CHARS) return undefined;
  return { title: "OWS signer: approve this signature?", body };
}
