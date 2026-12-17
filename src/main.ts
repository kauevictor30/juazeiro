import { loadConfig } from "@caatinga/core";
import { startApi } from "./api.ts";
import { ArtifactRegistry } from "./artifacts.ts";
import { Chain } from "./chain.ts";
import { config } from "./config.ts";
import { UpgradeGuard } from "./guard.ts";
import { Indexer } from "./indexer.ts";
import { logger } from "./log.ts";
import { coinbase, coingecko, kraken, median, mock, type PriceFeed } from "./price-feed.ts";
import { Relayer } from "./relayer.ts";
import { loadSigner } from "./signer.ts";
import { Store } from "./store.ts";

const log = logger("juazeiro");

async function main() {
  // Network settings come from caatinga.config.ts, contract IDs from caatinga.artifacts.json.
  const caatinga = await loadConfig({ cwd: config.projectDir });
  const network = caatinga.networks[config.network];
  if (!network) throw new Error(`Network "${config.network}" is not defined in caatinga.config.ts`);

  const chain = new Chain(config.rpcUrlOverride ?? network.rpcUrl, network.networkPassphrase);
  const registry = new ArtifactRegistry(config.projectDir, config.network, config.contract);
  await registry.load();
  registry.start();

  // Read-only mode (JUAZEIRO_READ_ONLY=1): artifacts + indexer + API, no signer and no on-chain writes.
  const signer = config.readOnly ? undefined : await loadSigner();
  const store = new Store(config.dbPath);
  let writes: { guard: UpgradeGuard; relayer: Relayer } | undefined;
  let feedName = "none (read-only)";
  if (signer) {
    const guard = new UpgradeGuard(registry, chain, signer.publicKey());
    const feeds: Record<typeof config.priceSource, () => PriceFeed> = {
      median: () => median([coingecko(config.maxPriceAgeMs), kraken(), coinbase(config.maxPriceAgeMs)]),
      coingecko: () => coingecko(config.maxPriceAgeMs),
      mock,
    };
    const feed = feeds[config.priceSource]?.();
    if (!feed) throw new Error(`JUAZEIRO_PRICE_SOURCE must be median, coingecko or mock, got "${config.priceSource}"`);
    const relayer = new Relayer(store, chain, registry, guard, signer, feed, {
      roundMs: config.roundMs,
      maxDeviationPct: config.maxDeviationPct,
      publishDeviationPct: config.publishDeviationPct,
      heartbeatMs: config.heartbeatMs,
      maxJobAgeMs: config.maxJobAgeMs,
      faultCrashAfterSign: config.faultCrashAfterSign,
    });
    writes = { guard, relayer };
    feedName = feed.name;
    // React to artifact changes immediately instead of waiting for the next guard tick.
    registry.on("change", () => void guard.check());
  }
  const indexer = new Indexer(store, chain, registry, config.backfillLedgers);

  log.info("starting", {
    network: config.network,
    rpc: chain.rpcUrl,
    contract: config.contract,
    signer: signer?.publicKey() ?? "none (read-only)",
    priceSource: feedName,
    roundMs: config.roundMs,
  });

  if (writes) {
    await writes.guard.check();
    writes.guard.start(config.guardIntervalMs);
  }
  indexer.start(config.indexerIntervalMs);
  writes?.relayer.start();
  const server = startApi(config.port, {
    store,
    registry,
    writes,
    apiToken: config.apiToken,
    contract: config.contract,
    network: config.network,
    rpc: { url: network.rpcUrl, networkPassphrase: network.networkPassphrase },
    webDir: config.webDir,
  });

  const shutdown = (signal: string) => {
    log.info(`${signal} received, shutting down`);
    writes?.relayer.stop();
    indexer.stop();
    writes?.guard.stop();
    registry.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error("fatal", { error: err instanceof Error ? err.message : String(err), code: (err as { code?: string }).code });
  process.exit(1);
});
