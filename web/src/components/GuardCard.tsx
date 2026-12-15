import type { Health } from "../api";
import { relativeTime } from "../format";
import { Card } from "./Card";

function HashRow({ label, hash, mismatch }: { label: string; hash: string | null; mismatch: boolean }) {
  return (
    <div className={`hash-box ${mismatch ? "hash-mismatch" : ""}`}>
      <span className="muted">{label}</span>
      <code className="mono">{hash ?? "unavailable"}</code>
      {mismatch && <strong className="warn-text">MISMATCH</strong>}
    </div>
  );
}

export function GuardCard({ health, now }: { health: Health | undefined; now: number }) {
  if (!health) {
    return (
      <Card title="Upgrade Guard" id="guard-title" className="hero">
        <p className="muted">Waiting for /health…</p>
      </Card>
    );
  }
  const { guard } = health;
  if (!guard) {
    return (
      <Card title="Upgrade Guard" id="guard-title" className="hero hero-readonly">
        <p className="hero-state hero-state-readonly" role="status">
          READ-ONLY
        </p>
        <p className="hero-reason">
          This instance indexes and serves the price feed but holds no signer, so it never writes on-chain and the
          guard is not running. The relayer instance publishes the rounds shown below.
        </p>
        <div className="hash-grid">
          <HashRow label="Artifact wasmHash" hash={health.contract.wasmHash} mismatch={false} />
        </div>
        <p className="meta">
          <span>Reads: {health.reads}</span>
          <span>Writes: {health.writes}</span>
          <span>Indexer ledger: {health.indexer.latestLedger.toLocaleString("en-US")}</span>
        </p>
      </Card>
    );
  }
  const mismatch = guard.onChainWasmHash !== guard.artifactWasmHash;
  const state = guard.writable ? "ok" : "paused";

  return (
    <Card
      title="Upgrade Guard"
      id="guard-title"
      className={`hero hero-${state}`}
      aside={<span className={`pill pill-${health.status}`}>status: {health.status}</span>}
    >
      <p className={`hero-state hero-state-${state}`} role="status">
        {guard.writable ? "WRITES ENABLED" : "WRITES PAUSED"}
      </p>
      <p className="hero-reason">{guard.reason}</p>
      <div className="hash-grid">
        <HashRow label="Artifact wasmHash" hash={guard.artifactWasmHash} mismatch={mismatch} />
        <HashRow label="On-chain wasmHash" hash={guard.onChainWasmHash ?? null} mismatch={mismatch} />
      </div>
      <p className="meta">
        <span>Checked {relativeTime(guard.checkedAt, now)}</span>
        <span>Reads: {health.reads}</span>
        <span>Writes: {health.writes}</span>
        <span>Indexer ledger: {health.indexer.latestLedger.toLocaleString("en-US")}</span>
      </p>
    </Card>
  );
}
