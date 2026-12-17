# Price data sources: quota and licence

The default feed (`JUAZEIRO_PRICE_SOURCE=median`) reads CoinGecko, Kraken and Coinbase every `JUAZEIRO_ROUND_MS`
(30 s) and publishes the median on-chain. Publishing on-chain is redistribution: anyone can read the contract and the
events. This page records what each provider's public terms say about that, checked on 2026-12-17.

**Status: no provider has confirmed in writing yet.** The public terms below are a starting point, not an answer.
Mainnet stays blocked on a written answer from each provider (see [Open questions](#open-questions)).

## Quota

At one read every 30 s, each source gets about **86 400 calls a month** (2 880 a day). Publishing on deviation or
heartbeat (#6) lowers on-chain writes, not reads: the price is still read every round.

| Source | Endpoint used | Key | Published limit | Fits 86 400/month? |
| --- | --- | --- | --- | --- |
| CoinGecko | `api.coingecko.com/api/v3/simple/price` | none (keyless public API) | Demo plan: 10 000 call credits/month, 30 calls/min; the keyless API has its own, lower limits | **No.** Needs a paid plan, or reads every ~4.5 min (10 000/month) |
| Kraken | `api.kraken.com/0/public/Ticker?pair=XLMUSD` | none | Public endpoints throttled per IP; Kraken suggests about one call per second | Yes (one call per 30 s) |
| Coinbase Exchange | `api.exchange.coinbase.com/products/XLM-USD/ticker` | none | Public endpoints: 10 requests/s per IP, bursts of 15 | Yes |

## Licence

| Source | What the public terms say | Answer for on-chain publishing |
| --- | --- | --- |
| CoinGecko | The free Demo plan requires attribution ("Data provided by CoinGecko"). The pricing FAQ says redistribution of data and white labelling are outside the standard API terms and need an **Enterprise** plan (custom data licence). | **Not allowed on the free plan, as far as the public terms say.** Needs an Enterprise data licence, or CoinGecko removed from the mainnet feed. |
| Kraken | The public Ticker needs no account. The search found no API-specific clause on redistributing market data; the general Terms of Service do not cover it. | **Unknown.** Ask Kraken support for the API / market data terms. |
| Coinbase Exchange | Using the Market Data API binds the user to the Coinbase **Market Data Terms of Use**. Coinbase runs a programme of authorised redistribution partners that others can apply to. | **Probably needs authorisation.** Read the Market Data Terms in full and ask whether a public oracle needs to be a redistribution partner. |

## Open questions

Before mainnet (#17), each of these needs a written answer, recorded here with the date and who answered:

1. **CoinGecko:** price and scope of a data licence that covers publishing XLM/USD on a public ledger, and whether
   the Demo or Analyst plan quota covers it with attribution in the contract metadata or the API.
2. **Kraken:** whether the public Ticker may be used to feed a public on-chain oracle.
3. **Coinbase:** whether this use needs the authorised redistribution programme.

If a provider says no, it leaves the median: `src/main.ts` builds the source list, and the median still needs at
least two valid answers, so a third independent source has to replace it.

## References

- CoinGecko: [API pricing and plans](https://www.coingecko.com/en/api/pricing), [API Terms of Service](https://www.coingecko.com/en/api_terms), [data licence](https://www.coingecko.com/en/api/enterprise/data-license), [attribution guide](https://brand.coingecko.com/resources/attribution-guide), [keyless public API](https://docs.coingecko.com/docs/keyless-public-api)
- Kraken: [Ticker endpoint](https://docs.kraken.com/api/docs/rest-api/get-ticker-information/), [REST rate limits](https://docs.kraken.com/exchange/guides/rest/ratelimits.md), [API rate limits (support)](https://support.kraken.com/hi/articles/206548367)
- Coinbase: [Market Data Terms of Use](https://www.coinbase.com/legal/market_data), [Exchange REST rate limits](https://docs.cdp.coinbase.com/exchange/rest-api/rate-limits), [institutional market data](https://www.coinbase.com/institutional/market-data)
