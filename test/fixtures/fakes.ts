import type { Approval, Approver, DialogText } from "../../src/approval/types.js";
import type { Decoded, Decoders } from "../../src/policy/action.js";
import type { Price, PriceSource } from "../../src/policy/price.js";
import type { FakeClock } from "./clock.js";

export interface FakeApprover extends Approver {
  shown: DialogText[];
  answer: Approval | "never";
}

export function fakeApprover(answer: Approval | "never" = "denied"): FakeApprover {
  const approver: FakeApprover = {
    shown: [],
    answer,
    ask: async (text) => {
      approver.shown.push(text);
      return approver.answer === "never" ? new Promise<Approval>(() => undefined) : approver.answer;
    },
    dispose: () => undefined,
  };
  return approver;
}

export interface FakePrices extends PriceSource {
  value: Price | Error | undefined;
  /** The coins asked for, by CoinGecko id. */
  asked: string[];
}

/** One dollar per whole coin, always fresh, unless a test sets something else. */
export function fakePrices(clock: FakeClock): FakePrices {
  const prices: FakePrices = {
    value: undefined,
    asked: [],
    get: async (priceId) => {
      prices.asked.push(priceId);
      if (prices.value instanceof Error) throw prices.value;
      return prices.value ?? { usdE9: 1_000_000_000n, asOf: clock.now() };
    },
  };
  return prices;
}

export type Scripted = (payload: string) => Decoded;

/** Decoders whose result a test chooses, so policy can be tested without chain bytes. */
export function scriptedDecoders(script: Scripted): Decoders {
  const decode = async (payload: string) => script(payload);
  return { transaction: { evm: decode, solana: decode, xrpl: decode, stellar: decode }, typedData: decode };
}
