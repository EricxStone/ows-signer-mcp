import { z } from "zod";
import type { Clock } from "../requests/types.js";

const MAX_AGE_MS = 10 * 60_000;
const CACHE_MS = 60_000;
const TIMEOUT_MS = 5_000;
const COINGECKO_URL = "https://api.coingecko.com/api/v3/simple/price";

export interface Price {
  /** Dollars per whole coin, times 10^9. */
  usdE9: bigint;
  /** When the price was last updated, in ms. */
  asOf: number;
}
export interface PriceSource {
  /** Takes CoinGecko's name for the coin. */
  get(priceId: string): Promise<Price>;
}

export const isUsable = ({ usdE9, asOf }: Price, now: number): boolean =>
  usdE9 > 0n && Math.abs(now - asOf) <= MAX_AGE_MS;

const coin = z
  .object({ usd: z.number().positive().max(1_000_000), last_updated_at: z.number().int().positive() })
  .transform(({ usd, last_updated_at }): Price => ({
    usdE9: BigInt(Math.ceil(usd * 1e9)),
    asOf: last_updated_at * 1000,
  }));
type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export function createCoinGeckoPrices(clock: Clock, fetcher: Fetch = fetch): PriceSource {
  const cache = new Map<string, { at: number; price: Promise<Price> }>();

  const load = async (priceId: string): Promise<Price> => {
    const query = new URLSearchParams({ ids: priceId, vs_currencies: "usd", include_last_updated_at: "true" });
    const response = await fetcher(`${COINGECKO_URL}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`CoinGecko answered ${response.status}`);
    const price = z.record(z.string(), coin).parse(await response.json())[priceId];
    if (!price) throw new Error(`CoinGecko has no price for ${priceId}`);
    return price;
  };

  return {
    async get(priceId) {
      const now = clock.now();
      const cached = cache.get(priceId);
      const current = cached && now - cached.at < CACHE_MS && now >= cached.at ? cached : { at: now, price: load(priceId) };
      cache.set(priceId, current);
      try {
        return await current.price;
      } catch (error) {
        if (cache.get(priceId) === current) cache.delete(priceId);
        throw error;
      }
    },
  };
}
