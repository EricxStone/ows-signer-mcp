import type { Chain } from "../config/chains.js";
import type { Money } from "./action.js";
import { isUsable, type Price } from "./price.js";

const MICRO = 1_000_000n;
const PRICE_SCALE = 1_000n; // usdE9 to millionths of a dollar

const divideUp = (value: bigint, divisor: bigint): bigint => (value + divisor - 1n) / divisor;

export const nativeToMicroUsd = (baseUnits: bigint, decimals: number, price: Price): bigint =>
  divideUp(baseUnits * price.usdE9, 10n ** BigInt(decimals) * PRICE_SCALE);

const usdcToMicroUsd = (baseUnits: bigint, decimals: number): bigint =>
  divideUp(baseUnits * MICRO, 10n ** BigInt(decimals));

export interface Cost {
  /** undefined when there is no usable price. */
  amount?: bigint;
  fee?: bigint;
}

export const needsPrice = ({ spend, fee }: Money): boolean =>
  fee > 0n || spend.some(({ asset, baseUnits }) => asset === "native" && baseUnits > 0n);

/** Every conversion rounds up. One USDC counts as one dollar. */
export function costOf({ spend, fee }: Money, chain: Chain, price: Price | undefined, now: number): Cost {
  const usable = price && isUsable(price, now) ? price : undefined;
  const native = (baseUnits: bigint): bigint | undefined => {
    if (baseUnits === 0n) return 0n;
    return usable && nativeToMicroUsd(baseUnits, chain.native.decimals, usable);
  };
  const amount = spend.reduce<bigint | undefined>((sum, { asset, baseUnits }) => {
    const value = asset === "usdc" ? usdcToMicroUsd(baseUnits, chain.usdcDecimals) : native(baseUnits);
    return sum === undefined || value === undefined ? undefined : sum + value;
  }, 0n);
  const feeUsd = native(fee);
  return {
    ...(amount === undefined ? {} : { amount }),
    ...(feeUsd === undefined ? {} : { fee: feeUsd }),
  };
}

export function formatUnits(baseUnits: bigint, decimals: number, minDecimals = 0): string {
  const digits = baseUnits.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "").padEnd(minDecimals, "0");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const formatUsd = (microUsd: bigint): string => `${formatUnits(microUsd, 6, 2)} USD`;

export const spendParts = ({ spend }: Money, chain: Chain): { asset: string; amount: string }[] =>
  spend.map(({ asset, baseUnits }) =>
    asset === "usdc"
      ? { asset: "USDC", amount: formatUnits(baseUnits, chain.usdcDecimals) }
      : { asset: chain.native.symbol, amount: formatUnits(baseUnits, chain.native.decimals) },
  );
