import { EventEmitter } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import { readArtifacts, type ContractArtifact } from "@caatinga/core";
import { logger } from "./log.ts";

const log = logger("artifacts");
const FILE = "caatinga.artifacts.json";

export interface LineageMember {
  contractId: string;
  wasmHash: string;
  deployedAt: string;
  supersededAt?: string;
  reason?: string;
  upgradeType?: string;
  current: boolean;
}

/**
 * Single source of truth for contract IDs: caatinga.artifacts.json, parsed and validated by
 * @caatinga/core. The registry hot-reloads the file and only ever swaps to a *valid* snapshot,
 * so a half-written or hand-broken file never reaches the relayer (last-good wins).
 *
 * Emits "change" with (next, previous) when contractId or wasmHash changes.
 */
export class ArtifactRegistry extends EventEmitter {
  private entry: ContractArtifact | undefined;
  private watcher: FSWatcher | undefined;
  private poll: NodeJS.Timeout | undefined;
  private debounce: NodeJS.Timeout | undefined;

  constructor(
    private readonly projectDir: string,
    private readonly network: string,
    private readonly contract: string
  ) {
    super();
  }

  get current(): ContractArtifact {
    if (!this.entry) throw new Error("artifacts not loaded");
    return this.entry;
  }

  /** Throws on the first load; afterwards a bad file only logs and keeps the last-good entry. */
  async load(): Promise<void> {
    const artifacts = await readArtifacts(this.projectDir);
    const next = artifacts.networks[this.network]?.contracts[this.contract];
    if (!next) {
      throw new Error(
        `Contract "${this.contract}" has no artifact on network "${this.network}". ` +
          `Run: npx ctg deploy ${this.contract} --network ${this.network} --source <identity>`
      );
    }
    const prev = this.entry;
    this.entry = next;
    if (!prev) {
      log.info("loaded", { contract: this.contract, contractId: next.contractId, wasmHash: next.wasmHash });
    } else if (prev.contractId !== next.contractId || prev.wasmHash !== next.wasmHash) {
      log.warn("artifact changed — hot-swapping without restart", {
        contractId: `${short(prev.contractId)} -> ${short(next.contractId)}`,
        wasmHash: `${short(prev.wasmHash)} -> ${short(next.wasmHash)}`,
        upgradeStrategy: next.upgradeStrategy,
      });
      this.emit("change", next, prev);
    }
  }

  /** fs.watch for low latency + a slow poll as a safety net (editors and git use atomic renames). */
  start(pollMs = 10_000): void {
    const reload = () => {
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => {
        this.load().catch((err) =>
          log.error("artifacts file rejected, keeping last-good snapshot", {
            error: err instanceof Error ? err.message : String(err),
            code: (err as { code?: string }).code,
          })
        );
      }, 200);
    };
    this.watcher = watch(this.projectDir, (_event, filename) => {
      if (filename === FILE) reload();
    });
    this.poll = setInterval(reload, pollMs);
  }

  stop(): void {
    this.watcher?.close();
    clearInterval(this.poll);
    clearTimeout(this.debounce);
  }

  /**
   * Every contract instance that ever backed this logical contract, current first.
   * In-place upgrades share one contractId; redeploys add new IDs.
   */
  lineage(): LineageMember[] {
    const entry = this.current;
    const members: LineageMember[] = [
      {
        contractId: entry.contractId,
        wasmHash: entry.wasmHash,
        deployedAt: entry.deployedAt,
        upgradeType: entry.upgradeStrategy,
        current: true,
      },
    ];
    for (const h of [...(entry.history ?? [])].reverse()) {
      members.push({
        contractId: h.contractId,
        wasmHash: h.wasmHash,
        deployedAt: h.deployedAt,
        supersededAt: h.supersededAt,
        reason: h.reason,
        upgradeType: h.upgradeType,
        current: false,
      });
    }
    return members;
  }

  lineageContractIds(): string[] {
    return [...new Set(this.lineage().map((m) => m.contractId))];
  }
}

export function short(value: string | undefined): string {
  return value ? `${value.slice(0, 6)}…${value.slice(-4)}` : "∅";
}
