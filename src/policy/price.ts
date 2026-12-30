import { z } from "zod";
import type { NativeAsset } from "../config/chains.js";
import type { Clock } from "../requests/types.js";

const MAX_AGE_MS = 10 * 60_000;
const CACHE_MS = 60_000;
const TIMEOUT_MS = 5_000;
const COINGECKO_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=ethereum,solana,ripple&vs_currencies=usd&include_last_updated_at=true";

export interface Price {
  /** Dollars per whole coin, times 10^9. */
  usdE9: bigint;
  /** When the price was last updated, in ms. */
  asOf: number;
}
export interface PriceSource {
  get(asset: NativeAsset): Promise<Price>;
}

export const isUsable = ({ usdE9, asOf }: Price, now: number): boolean =>
  usdE9 > 0n && Math.abs(now - asOf) <= MAX_AGE_MS;

const coin = z
  .object({ usd: z.number().positive().max(1_000_000), last_updated_at: z.number().int().positive() })
  .transform(({ usd, last_updated_at }): Price => ({
    usdE9: BigInt(Math.ceil(usd * 1e9)),
    asOf: last_updated_at * 1000,
  }));
const quoteSchema = z
  .object({ ethereum: coin, solana: coin, ripple: coin })
  .transform(({ ethereum, solana, ripple }): Record<NativeAsset, Price> => ({ ETH: ethereum, SOL: solana, XRP: ripple }));

type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export function createCoinGeckoPrices(clock: Clock, fetcher: Fetch = fetch): PriceSource {
  let cached: { at: number; quote: Promise<Record<NativeAsset, Price>> } | undefined;

  const load = async (): Promise<Record<NativeAsset, Price>> => {
    const response = await fetcher(COINGECKO_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`CoinGecko answered ${response.status}`);
    return quoteSchema.parse(await response.json());
  };

  return {
    async get(asset) {
      const now = clock.now();
      if (!cached || now - cached.at >= CACHE_MS || now < cached.at) cached = { at: now, quote: load() };
      const current = cached;
      try {
        return (await current.quote)[asset];
      } catch (error) {
        if (cached === current) cached = undefined;
        throw error;
      }
    },
  };
}
