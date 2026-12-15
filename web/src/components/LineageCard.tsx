import type { Lineage } from "../api";
import { contractUrl, shorten } from "../format";
import { Card } from "./Card";

export function LineageCard({ lineage }: { lineage: Lineage | undefined }) {
  return (
    <Card title="Lineage" id="lineage-title">
      {!lineage ? (
        <p className="empty">Loading…</p>
      ) : (
        <ol className="timeline">
          {lineage.members.map((m, i) => (
            <li key={`${m.contractId}-${m.wasmHash}-${i}`} className={m.current ? "current" : ""}>
              <div className="tl-top">
                <a className="mono" href={contractUrl(m.contractId)} target="_blank" rel="noreferrer" title={m.contractId}>
                  {shorten(m.contractId)}
                </a>
                {m.current && <span className="pill pill-ok">current</span>}
                <span className="badge">{m.upgradeType}</span>
              </div>
              <p className="mono muted tl-hash" title={m.wasmHash}>
                wasm {shorten(m.wasmHash, 10, 8)}
              </p>
              <p className="muted">{m.indexedEvents} indexed events</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
