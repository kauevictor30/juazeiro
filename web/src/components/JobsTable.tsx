import type { Job } from "../api";
import { formatPrice, shorten, txUrl } from "../format";
import { Card } from "./Card";

export function JobsTable({ jobs }: { jobs: Job[] | undefined }) {
  return (
    <Card title="Relayer jobs" id="jobs-title" aside={<span className="muted">latest 20</span>}>
      {!jobs ? (
        <p className="empty">Loading…</p>
      ) : jobs.length === 0 ? (
        <p className="empty">No jobs yet.</p>
      ) : (
        <div className="table-wrap" tabIndex={0} role="region" aria-labelledby="jobs-title">
          <table>
            <thead>
              <tr>
                <th scope="col">Round</th>
                <th scope="col">Price (USD)</th>
                <th scope="col">Status</th>
                <th scope="col">Attempts</th>
                <th scope="col">Tx</th>
                <th scope="col">Error</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.idem_key}>
                  <td className="mono">{j.round}</td>
                  <td className="mono">{formatPrice(j.price)}</td>
                  <td>
                    <span className={`pill pill-job-${j.status}`}>{j.status}</span>
                  </td>
                  <td>{j.attempts}</td>
                  <td>
                    {j.tx_hash ? (
                      <a className="mono" href={txUrl(j.tx_hash)} target="_blank" rel="noreferrer" title={j.tx_hash}>
                        {shorten(j.tx_hash, 6, 4)}
                      </a>
                    ) : (
                      <span className="muted">none</span>
                    )}
                  </td>
                  <td className="err-cell" title={j.last_error ?? undefined}>
                    {j.last_error ?? ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
