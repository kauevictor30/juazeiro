import type { Health } from "../api";
import { contractUrl, shorten } from "../format";
import { CopyButton } from "./CopyButton";

export function Header({ health }: { health: Health | undefined }) {
  const id = health?.contract.contractId;
  return (
    <header className="app-header">
      <div className="brand">
        <h1>
          <img src={`${import.meta.env.BASE_URL}wordmark.svg`} alt="Juazeiro — Oracle for Stellar" width={145} height={44} />
        </h1>
        {health && <span className="badge badge-wood">{health.contract.network}</span>}
      </div>
      <div className="contract-id">
        <span className="muted">Contract</span>
        {id ? (
          <>
            <a className="mono" href={contractUrl(id)} target="_blank" rel="noreferrer" title={id}>
              {shorten(id)}
            </a>
            <CopyButton value={id} label="Copy contract ID" />
          </>
        ) : (
          <span className="mono muted">waiting for service…</span>
        )}
      </div>
    </header>
  );
}
