import { loadConfig } from "@caatinga/core";
import { startApi } from "./api.ts";
import { ArtifactRegistry } from "./artifacts.ts";
import { Chain } from "./chain.ts";
import { config } from "./config.ts";
import { UpgradeGuard } from "./guard.ts";
import { Indexer } from "./indexer.ts";
import { logger } from "./log.ts";
import { coingecko, mock } from "./price-feed.ts";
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

  const signer = await loadSigner();
  const store = new Store(config.dbPath);
  const guard = new UpgradeGuard(registry, chain, signer.publicKey());
  const feed = config.priceSource === "mock" ? mock() : coingecko(config.maxPriceAgeMs);
  const relayer = new Relayer(store, chain, registry, guard, signer, feed, {
    roundMs: config.roundMs,
    maxDeviationPct: config.maxDeviationPct,
    faultCrashAfterSign: config.faultCrashAfterSign,
  });
  const indexer = new Indexer(store, chain, registry, config.backfillLedgers);

  // React to artifact changes immediately instead of waiting for the next guard tick.
  registry.on("change", () => void guard.check());

  log.info("starting", {
    network: config.network,
    rpc: chain.rpcUrl,
    contract: config.contract,
    signer: signer.publicKey(),
    priceSource: feed.name,
    roundMs: config.roundMs,
  });

  await guard.check();
  guard.start(config.guardIntervalMs);
  indexer.start(config.indexerIntervalMs);
  relayer.start();
  const server = startApi(config.port, {
    store,
    registry,
    guard,
    relayer,
    contract: config.contract,
    network: config.network,
  });

  const shutdown = (signal: string) => {
    log.info(`${signal} received, shutting down`);
    relayer.stop();
    indexer.stop();
    guard.stop();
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
