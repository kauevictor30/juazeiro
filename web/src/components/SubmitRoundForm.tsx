import { useId, useState, type FormEvent } from "react";
import { submitRound, type SubmitOutcome } from "../api";
import { IDEMPOTENCY_KEY_RE, randomKey } from "../format";
import { Card } from "./Card";

function describe(o: SubmitOutcome): { tone: "ok" | "warn" | "err"; title: string; detail: string } {
  const job = o.body.job;
  const jobInfo = job ? ` Job status: ${job.status}, round ${job.round}.` : "";
  switch (o.status) {
    case 202:
      return { tone: "ok", title: "202 Accepted", detail: `New job queued.${jobInfo}` };
    case 200:
      return { tone: "warn", title: "200 Replayed", detail: `Same key and body: existing job returned, nothing new queued.${jobInfo}` };
    case 409:
      return { tone: "err", title: "409 Conflict", detail: "This Idempotency-Key was already used with a different round/price. Generate a new key." };
    case 400:
      return { tone: "err", title: "400 Bad request", detail: o.body.error ?? "Invalid request." };
    case 503:
      return { tone: "warn", title: "503 Read-only", detail: "This instance has no signer and does not submit rounds." };
    default:
      return { tone: "err", title: `${o.status} Unexpected`, detail: o.body.error ?? "Unexpected response." };
  }
}

export function SubmitRoundForm({ readOnly }: { readOnly: boolean }) {
  const uid = useId();
  const [round, setRound] = useState("");
  const [price, setPrice] = useState("");
  const [key, setKey] = useState(randomKey);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SubmitOutcome | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);

  const keyValid = IDEMPOTENCY_KEY_RE.test(key);
  const roundValid = /^[1-9]\d{0,15}$/.test(round) && Number.isSafeInteger(Number(round));
  const priceValid = /^[1-9]\d{0,30}$/.test(price);
  const canSubmit = !readOnly && keyValid && roundValid && priceValid && !busy;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setNetworkError(null);
    try {
      setOutcome(await submitRound(key, Number(round), price));
    } catch {
      setOutcome(null);
      setNetworkError("Could not reach the service.");
    } finally {
      setBusy(false);
    }
  };

  const result = outcome ? describe(outcome) : null;

  return (
    <Card title="Submit round" id="submit-title">
      {readOnly && (
        <p className="muted">
          Disabled on this public read-only instance. Run Juazeiro with a signer to submit rounds (see the README).
        </p>
      )}
      <form onSubmit={onSubmit} className="form" noValidate>
        <div className="field">
          <label htmlFor={`${uid}-round`}>Round</label>
          <input id={`${uid}-round`} inputMode="numeric" value={round} onChange={(e) => setRound(e.target.value.trim())} aria-invalid={round !== "" && !roundValid} aria-describedby={`${uid}-round-h`} />
          <small id={`${uid}-round-h`} className={round !== "" && !roundValid ? "err-text" : "muted"}>
            Positive integer, greater than the contract's last round.
          </small>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-price`}>Price (integer, 7 decimals)</label>
          <input id={`${uid}-price`} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.trim())} aria-invalid={price !== "" && !priceValid} aria-describedby={`${uid}-price-h`} />
          <small id={`${uid}-price-h`} className={price !== "" && !priceValid ? "err-text" : "muted"}>
            Example: 1239660 = $0.1239660
          </small>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-key`}>Idempotency-Key</label>
          <div className="row">
            <input id={`${uid}-key`} className="mono" value={key} onChange={(e) => setKey(e.target.value)} aria-invalid={!keyValid} aria-describedby={`${uid}-key-h`} />
            <button type="button" className="btn btn-ghost" onClick={() => setKey(randomKey())}>
              New
            </button>
          </div>
          <small id={`${uid}-key-h`} className={keyValid ? "muted" : "err-text"}>
            1 to 128 characters: letters, digits, _ : . -
          </small>
        </div>
        <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
          {busy ? "Submitting…" : "Submit round"}
        </button>
      </form>
      <div aria-live="polite">
        {result && (
          <div className={`result result-${result.tone}`}>
            <strong>{result.title}</strong>
            <p>{result.detail}</p>
          </div>
        )}
        {networkError && (
          <div className="result result-err">
            <strong>Network error</strong>
            <p>{networkError}</p>
          </div>
        )}
      </div>
    </Card>
  );
}
