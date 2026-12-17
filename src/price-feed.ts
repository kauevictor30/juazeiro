import { ChainError } from "./chain.ts";

/** Prices are published as i128 with 7 decimals (1 XLM/USD = 10_000_000). */
export const PRICE_DECIMALS = 7;

export interface PriceFeed {
  name: string;
  fetchPrice(): Promise<bigint>;
}

export function coingecko(maxAgeMs: number): PriceFeed {
  return {
    name: "coingecko:stellar/usd",
    async fetchPrice() {
      const res = await fetch(
        "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd&include_last_updated_at=true",
        { signal: AbortSignal.timeout(5_000) }
      );
      if (!res.ok) throw new Error(`coingecko HTTP ${res.status}`); // plain Error → retryable
      const body = (await res.json()) as { stellar?: { usd?: number; last_updated_at?: number } };
      const usd = body.stellar?.usd;
      if (typeof usd !== "number" || !(usd > 0)) throw new ChainError("coingecko returned no usable price", "permanent");
      const updatedAt = body.stellar?.last_updated_at;
      if (typeof updatedAt !== "number" || Date.now() - updatedAt * 1000 > maxAgeMs) {
        throw new ChainError(`coingecko price is stale (last_updated_at=${updatedAt})`, "permanent");
      }
      return BigInt(Math.round(usd * 10 ** PRICE_DECIMALS));
    },
  };
}

/**
 * Deviation check before a price is signed. A reading more than `maxDeviationPct` away from the
 * last accepted one is held back; it is accepted only if the next reading confirms it (lands
 * within the band around it), so a one-off bad tick is dropped but a real market move gets through.
 */
export class PriceSanity {
  private pending: bigint | undefined;

  /** `last` seeds the reference (last price on-chain), so a restart does not wave the first reading through. */
  constructor(
    private readonly maxDeviationPct: number,
    private last?: bigint
  ) {}

  check(price: bigint): { ok: true } | { ok: false; reason: string } {
    if (this.last === undefined || this.within(price, this.last)) return this.accept(price);
    if (this.pending !== undefined && this.within(price, this.pending)) return this.accept(price);
    this.pending = price;
    return { ok: false, reason: `moved more than ${this.maxDeviationPct}% from ${this.last}; waiting for confirmation` };
  }

  private within(price: bigint, ref: bigint): boolean {
    const diff = price > ref ? price - ref : ref - price;
    return Number(diff) * 100 <= Number(ref) * this.maxDeviationPct;
  }

  private accept(price: bigint): { ok: true } {
    this.last = price;
    this.pending = undefined;
    return { ok: true };
  }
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
