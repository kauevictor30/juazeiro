import { ChainError } from "./chain.ts";

/** Prices are published as i128 with 7 decimals (1 XLM/USD = 10_000_000). */
export const PRICE_DECIMALS = 7;

export interface PriceFeed {
  name: string;
  fetchPrice(): Promise<bigint>;
}

export function coingecko(): PriceFeed {
  return {
    name: "coingecko:stellar/usd",
    async fetchPrice() {
      const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd", {
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) throw new Error(`coingecko HTTP ${res.status}`); // plain Error → retryable
      const body = (await res.json()) as { stellar?: { usd?: number } };
      const usd = body.stellar?.usd;
      if (typeof usd !== "number" || !(usd > 0)) throw new ChainError("coingecko returned no usable price", "permanent");
      return BigInt(Math.round(usd * 10 ** PRICE_DECIMALS));
    },
  };
}

/** Deterministic random walk around $0.30 for offline demos. Clearly labelled as mock. */
export function mock(): PriceFeed {
  let price = 3_000_000n;
  return {
    name: "mock:random-walk",
    async fetchPrice() {
      price += BigInt(Math.round((Math.random() - 0.5) * 60_000));
      if (price < 1n) price = 1n;
      return price;
    },
  };
}
