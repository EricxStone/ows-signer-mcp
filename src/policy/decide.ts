import { isPlaceholder, normalizeAddress } from "../config/addresses.js";
import type { Family } from "../config/chains.js";
import type { Rules } from "../config/rules.js";
import type { Counterparty, DecodedAction } from "./action.js";
import type { Reservation } from "./budget.js";
import { formatUsd, type Cost } from "./money.js";

type Permission = "listed" | "any" | "no";

export function permissionFor(family: Family, rules: Rules, { role, address }: Counterparty): Permission {
  if (isPlaceholder(family, address)) return "no";
  const { listed, any } = rules.allowed[family];
  if (listed.has(normalizeAddress(family, address))) return "listed";
  return any && role !== "program" ? "any" : "no";
}

export interface Assessment {
  /** Why the user must be asked. Empty when only the budget is left to check. */
  reasons: string[];
  /** True when at least one counterparty is allowed by "*" alone. */
  onlyByWildcard: boolean;
}

export function assess(action: DecodedAction, family: Family, rules: Rules, cost: Cost): Assessment {
  const permissions = action.counterparties.map((party) => ({ party, permission: permissionFor(family, rules, party) }));
  const notAllowed = permissions
    .filter(({ permission }) => permission === "no")
    .map(({ party }) => `the ${party.role} ${party.address} is not on your allowed list`);
  const { amount: maxAmount, fee: maxFee } = rules.limits;
  const priced = cost.amount !== undefined && cost.fee !== undefined;
  const reasons = [
    ...action.askReasons,
    ...(action.counterparties.length === 0 && action.askReasons.length === 0 ? ["there is no known recipient"] : []),
    ...notAllowed,
    ...(priced ? [] : ["there is no usable price"]),
    ...(cost.amount !== undefined && cost.amount >= maxAmount
      ? [`the amount is not under your ${formatUsd(maxAmount)} limit`]
      : []),
    ...(cost.fee !== undefined && cost.fee > maxFee ? [`the network fee is over your ${formatUsd(maxFee)} limit`] : []),
  ];
  return { reasons, onlyByWildcard: permissions.some(({ permission }) => permission === "any") };
}

export function budgetReason(reservation: Exclude<Reservation, "reserved">, rules: Rules): string {
  switch (reservation) {
    case "hour":
      return `it would pass your hourly limit of ${formatUsd(rules.limits.hour)} for automatic signatures`;
    case "total":
      return `it would pass your total limit of ${formatUsd(rules.limits.total)} for automatic signatures; run reset-budget to start again`;
    case "unavailable":
      return "the budget file is unreadable or locked";
  }
}
