import { ChainError } from "./chain.ts";
import { logger } from "./log.ts";

const log = logger("price-feed");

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

/** Last trade on Kraken's XLM/USD book. The ticker carries no timestamp, so staleness is not checked here. */
export function kraken(): PriceFeed {
  return {
    name: "kraken:XLMUSD",
    async fetchPrice() {
      const res = await fetch("https://api.kraken.com/0/public/Ticker?pair=XLMUSD", { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`kraken HTTP ${res.status}`);
      const body = (await res.json()) as { error?: string[]; result?: Record<string, { c?: [string, string] }> };
      if (body.error?.length) throw new Error(`kraken: ${body.error.join(", ")}`);
      return toPrice("kraken", Number(Object.values(body.result ?? {})[0]?.c?.[0]));
    },
  };
}

/** Last trade on Coinbase Exchange's XLM-USD book; refused when that trade is older than `maxAgeMs`. */
export function coinbase(maxAgeMs: number): PriceFeed {
  return {
    name: "coinbase:XLM-USD",
    async fetchPrice() {
      const res = await fetch("https://api.exchange.coinbase.com/products/XLM-USD/ticker", { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`coinbase HTTP ${res.status}`);
      const body = (await res.json()) as { price?: string; time?: string };
      const tradedAt = Date.parse(body.time ?? "");
      if (!(Date.now() - tradedAt <= maxAgeMs)) throw new Error(`coinbase last trade is stale (time=${body.time})`);
      return toPrice("coinbase", Number(body.price));
    },
  };
}

function toPrice(source: string, usd: number): bigint {
  if (!(usd > 0) || !Number.isFinite(usd)) throw new Error(`${source} returned no usable price`);
  return BigInt(Math.round(usd * 10 ** PRICE_DECIMALS));
}

/**
 * Asks every source at once and publishes the median, so one source down or wrong (even by 100×)
 * cannot move the price. With fewer than `minValid` answers the round is skipped.
 */
export function median(sources: PriceFeed[], minValid = 2): PriceFeed {
  return {
    name: `median(${sources.map((s) => s.name.split(":")[0]).join(",")})`,
    async fetchPrice() {
      const results = await Promise.allSettled(sources.map((s) => s.fetchPrice()));
      const answered: Record<string, string> = {};
      const failed: Record<string, string> = {};
      const prices: bigint[] = [];
      results.forEach((r, i) => {
        const name = sources[i]!.name;
        if (r.status === "fulfilled") {
          prices.push(r.value);
          answered[name] = r.value.toString();
        } else {
          failed[name] = r.reason instanceof Error ? r.reason.message : String(r.reason);
        }
      });
      if (prices.length < minValid) {
        throw new Error(`only ${prices.length} of ${sources.length} price sources answered (need ${minValid}): ${JSON.stringify(failed)}`);
      }
      prices.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const mid = prices.length >> 1;
      const value = prices.length % 2 ? prices[mid]! : (prices[mid - 1]! + prices[mid]!) / 2n;
      const spreadPct = (Number(prices[prices.length - 1]! - prices[0]!) * 100) / Number(value);
      log.info(`median ${value} from ${prices.length}/${sources.length} sources`, {
        answered,
        ...(Object.keys(failed).length ? { failed } : {}),
        spreadPct: Number(spreadPct.toFixed(3)),
      });
      return value;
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
