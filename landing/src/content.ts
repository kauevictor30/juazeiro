// Everything the page says that is data: links, on-chain ids, modules, demos.

export const REPO = "https://github.com/kauevictor30/juazeiro";
export const VIDEO = "https://youtu.be/eaePpmIRGOk";
export const RELEASE = `${REPO}/releases/tag/v1.0.0`;
export const MAINNET_DOC = `${REPO}/blob/main/docs/MAINNET.md`;

const EXPERT = "https://stellar.expert/explorer/public";
export const CONTRACT_ID = "CC2UF3HA56LN5NO72OSKXQTSCLUBV3CG2ZG6UWJXQQLPLLYOLSTLECRY";
export const CONTRACT_URL = `${EXPERT}/contract/${CONTRACT_ID}`;
export const WASM_HASH = "a1a64544b0a1b42c8706fc6795474026d3bdc7c63b88029b3a3ceba2be3da4e9";

export const MAINNET_CALLS = [
  { fn: "submit", tx: "16558b2d46ccefbf71550ccf56e7ea773b2fbec81a4562a5df377fd5a86b7bb1" },
  { fn: "pause", tx: "56829e9958617eba2a6ec8d73548e937f8d379b92af6f21993e42d2417fcdec9" },
  { fn: "correct_last_price", tx: "0a5f05124b47995e94452ee1b5863916d18ea100e9ce0935c56925d62d9b5329" },
  { fn: "unpause", tx: "365f57022e625d0e64ca64e2b08566fcdcf67997aca88862b043be3da154cb9a" },
  { fn: "set_relayer", tx: "945dd8b4338e4f82b592eeef081b9edb8b1482525b148f12e22cec3a167311ba" },
].map((c) => ({ ...c, url: `${EXPERT}/tx/${c.tx}` }));

/** "CC2UF3HA…" → "CC2UF3…ECRY". */
export const short = (id: string, head = 6) => `${id.slice(0, head)}…${id.slice(-4)}`;

export const STATS = [
  { value: "0 s", label: "downtime during an in-place upgrade" },
  { value: "0", label: "duplicate rounds after a crash" },
  { value: "3", label: "layers of idempotency" },
  { value: "3", label: "price sources, median published" },
];

export const MODULES = [
  {
    path: "src/guard.ts",
    title: "Upgrade Guard",
    text: "Fail-closed circuit breaker. Before every write it compares the on-chain WASM hash with the artifact. Mismatch or RPC down: writes pause, reads continue, and they resume on their own.",
  },
  {
    path: "src/relayer.ts",
    title: "Relayer",
    text: "Write-ahead jobs (queued → signed → sent → confirmed). The signed envelope is stored before sending, so a crash resends the same bytes instead of a second transaction.",
  },
  {
    path: "src/indexer.ts",
    title: "Lineage indexer",
    text: "Follows the current contract ID plus every ID in its history, so a redeploy never splits the price series. Recovers when its cursor is older than the RPC keeps.",
  },
  {
    path: "src/price-feed.ts",
    title: "Sane prices",
    text: "Median of CoinGecko, Kraken and Coinbase. Stale readings and one-off spikes are held back until the next reading confirms the move.",
  },
  {
    path: "contracts/oracle",
    title: "SEP-40 contract",
    text: "lastprice, price and prices for consumers. Admin and relayer roles, pause, latest-price correction and in-place upgrade.",
  },
  {
    path: "web/",
    title: "Dashboard + wallet",
    text: "Guard state, prices, lineage and jobs. Connect Freighter, xBull or Albedo to publish, pause, correct or rotate the relayer, signed in your wallet.",
  },
];

export const DEMOS = [
  { src: "demo/upgrade.gif", alt: "In-place upgrade while the service runs", caption: "In-place upgrade: writes pause, artifacts hot-swap, writes resume." },
  { src: "demo/redeploy.gif", alt: "Redeploy to a new contract ID", caption: "Redeploy: the service follows the new contract ID and keeps the lineage." },
  { src: "demo/failures.gif", alt: "Flaky and down RPC", caption: "Flaky or down RPC: retries with backoff, fail-closed guard, backlog drains." },
  { src: "demo/crash.gif", alt: "Crash after signing", caption: "Crash after signing: the same envelope is resent, no duplicate." },
];

export const STEPS = [
  { title: "Full deploy", text: "Build, deploy and smoke-test with the Caatinga CLI:", code: "npm run build && npm run deploy" },
  { title: "Upgrade while it runs", text: "The guard pauses writes and resumes when the new WASM lands:", code: "npm run upgrade" },
  { title: "Read the price from a contract", text: "Call it on the oracle, like any SEP-40 feed:", code: "lastprice(asset)" },
];

export const COMPARISON = [
  { moment: "Contract upgraded in place", without: "Signs against WASM that no longer exists; transactions fail", with: "Guard sees the new hash, pauses writes, resumes when artifacts match" },
  { moment: "Contract redeployed (new ID)", without: "Price history splits in two; consumers lose the old series", with: "Indexer follows the whole lineage, one continuous series" },
  { moment: "Crash after signing", without: "Retry builds a second transaction: duplicate round", with: "Same stored envelope is resent; the network dedupes it" },
  { moment: "RPC flaky or down", without: "Blind retries, or writes against an unknown contract state", with: "Backoff + jitter on retryable errors only; fail-closed guard" },
  { moment: "One price source goes wrong", without: "A bad tick lands on-chain", with: "Median of 3 sources; spikes held until the next reading confirms" },
];

export const FLOW = [
  { name: "Price feed", detail: "CoinGecko · Kraken · Coinbase → median" },
  { name: "Relayer", detail: "write-ahead job, signed envelope stored" },
  { name: "Upgrade Guard", detail: "on-chain WASM hash = artifact?" },
  { name: "Soroban oracle", detail: "submit · SEP-40 lastprice" },
  { name: "Indexer + API", detail: "events → SQLite → /v1 → dashboard" },
];

export const TIMELINE = [
  { t: "t+0s", state: "ok", title: "Writing", text: "Rounds every 30 s. Guard: ledger matches artifacts." },
  { t: "t+1s", state: "warn", title: "ctg upgrade lands", text: "On-chain WASM hash changes before the artifacts file does." },
  { t: "t+1s", state: "warn", title: "Writes paused", text: "Reads keep serving. Queued rounds wait, nothing is signed." },
  { t: "t+2s", state: "warn", title: "Artifacts hot-swap", text: "caatinga.artifacts.json reloads, validated; last-good wins." },
  { t: "t+2s", state: "ok", title: "Writes resume", text: "Backlog drains in order. No restart, no lost round." },
];

/** Rendered in-site at docs/?doc=<slug> (docs.html, built from the same Markdown files as the repository). */
export const DOCS = [
  { slug: "readme", file: "README.md", title: "Overview", text: "What Juazeiro is, the components, quick start, the upgrade and failure demos, and every deployed contract." },
  { slug: "architecture", file: "docs/ARCHITECTURE.md", title: "Architecture", text: "One process, four loops, one SQLite file: how the guard, relayer, indexer and API share state." },
  { slug: "api", file: "docs/API.md", title: "HTTP API", text: "/health, /v1/prices, /v1/lineage, /v1/jobs and POST /v1/rounds with Idempotency-Key, with examples." },
  { slug: "mainnet", file: "docs/MAINNET.md", title: "Mainnet", text: "The mainnet contract and the five calls the dashboard makes, each with its screen, file and line." },
  { slug: "security", file: "docs/SECURITY.md", title: "Key management", text: "Admin and relayer keys, where each lives, and why neither ever reaches the repository or the logs." },
  { slug: "data-sources", file: "docs/DATA_SOURCES.md", title: "Price sources", text: "CoinGecko, Kraken and Coinbase: quotas, licences, and how the median and the spike filter work." },
  { slug: "friction-log", file: "docs/FRICTION_LOG.md", title: "Caatinga friction log", text: "What blocked while building on Caatinga, how long it cost, and the fix, kept live during the build." },
  { slug: "demo", file: "docs/DEMO.md", title: "Demo script", text: "The demo, step by step: deploy through Caatinga, upgrade and redeploy while running, failure handling." },
];

export const docUrl = (slug: string) => `docs/?doc=${slug}`;
