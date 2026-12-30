import { createGate, type GateAnswer } from "../approval/gate.js";
import { renderDialog } from "../approval/render.js";
import type { Approver } from "../approval/types.js";
import type { Chain } from "../config/chains.js";
import { explain } from "../explain.js";
import type { Clock, DecisionEntry, Outcome, RefusalReason, Result } from "../requests/types.js";
import type { Evaluate } from "../server.js";
import { SignatureMismatchError, type Signer } from "../signer/ows.js";
import type { Decoded, DecodedAction, Decoders } from "./action.js";
import { reserve } from "./budget.js";
import { assess, budgetReason } from "./decide.js";
import { costOf, formatUnits, formatUsd, needsPrice, spendParts, type Cost } from "./money.js";
import type { Price, PriceSource } from "./price.js";

export interface EvaluatorDeps {
  decoders: Decoders;
  prices: PriceSource;
  approver: Approver;
  clock: Clock;
  stateDir: string;
  warn(line: string): void;
  signer: Signer;
}

const UNANSWERED: Record<Exclude<GateAnswer, "approved">, Result> = {
  busy: { status: "refused", reason: "approval_busy" },
  cooldown: { status: "refused", reason: "cooldown" },
  denied: { status: "denied", reason: "denied_by_user" },
  error: { status: "denied", reason: "dialog_failed" },
  timeout: { status: "expired", reason: "approval_timeout" },
};

const refused = (reason: RefusalReason): Outcome => ({
  result: { status: "refused", reason },
  entry: { decision: "refuse" },
});

function describe({ counterparties, money }: DecodedAction, chain: Chain, cost: Cost): Omit<DecisionEntry, "decision"> {
  const recipient = [...new Set(counterparties.map(({ address }) => address))].join("+");
  const base = recipient === "" ? {} : { recipient };
  if (!money) return base;
  const parts = spendParts(money, chain);
  return {
    ...base,
    asset: parts.map((part) => part.asset).join("+"),
    amount: parts.map((part) => part.amount).join("+"),
    fee: `${formatUnits(money.fee, chain.native.decimals)} ${chain.native.symbol}`,
    ...(cost.amount !== undefined && cost.fee !== undefined ? { usd: formatUsd(cost.amount + cost.fee) } : {}),
  };
}

export function createEvaluator({ decoders, prices, approver, clock, stateDir, warn, signer }: EvaluatorDeps): Evaluate {
  const askUser = createGate(approver, clock);

  const priceAction = async ({ money }: DecodedAction, chain: Chain): Promise<Cost> => {
    if (!money) return { amount: 0n, fee: 0n };
    const price: Price | undefined = needsPrice(money)
      ? await prices.get(chain.native.priceId).catch(() => undefined)
      : undefined;
    return costOf(money, chain, price, clock.now());
  };

  const sign = async (decoded: Extract<Decoded, { action: DecodedAction }>): Promise<Result> => {
    try {
      return { status: "signed", ...(await decoded.sign(signer)) };
    } catch (error) {
      warn(`signing failed: ${explain(error)}`);
      const reason = error instanceof SignatureMismatchError ? "signature_mismatch" : "signer_unavailable";
      return { status: "failed", reason };
    }
  };

  return async (request, { rules, wallet }) => {
    const chain = rules.chains.get(request.chain);
    if (!chain) return refused("unsupported_chain");
    // OWS would refuse to sign, but only after the budget was used.
    if (!wallet.owsChainIds.includes(chain.owsId)) return refused("chain_needs_setup");
    const decode = request.kind === "typed_data" ? decoders.typedData : decoders.transaction[chain.family];
    const decoded = await decode(request.payload, { chain, rules, wallet, now: clock.now() }).catch((): Decoded => ({ refuse: "undecodable" }));
    if ("refuse" in decoded) return refused(decoded.refuse);

    const { action } = decoded;
    const cost = await priceAction(action, chain);
    const { reasons, onlyByWildcard } = assess(action, chain.family, rules, cost);
    const summary = describe(action, chain, cost);

    if (reasons.length === 0 && cost.amount !== undefined && cost.fee !== undefined) {
      const reservation = await reserve(stateDir, clock, rules.limits, cost.amount + cost.fee, warn);
      if (reservation === "reserved") {
        const entry: DecisionEntry = { decision: "auto", ...summary, ...(onlyByWildcard ? { allowedBy: "*" } : {}) };
        return { result: await sign(decoded), entry };
      }
      reasons.push(budgetReason(reservation, rules));
    }

    const entry: DecisionEntry = { decision: "ask", ...summary, why: reasons };
    const text = renderDialog(action, chain, cost, reasons);
    if (!text) return { result: { status: "refused", reason: "too_large_to_show" }, entry };
    const answer = await askUser(text);
    return { result: answer === "approved" ? await sign(decoded) : UNANSWERED[answer], entry };
  };
}
