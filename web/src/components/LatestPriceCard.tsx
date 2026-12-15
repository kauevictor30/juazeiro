import type { PriceEvent } from "../api";
import { formatPrice, shorten, txUrl } from "../format";
import { Card } from "./Card";

interface Props {
  price: PriceEvent | null | undefined;
  loaded: boolean;
}

export function LatestPriceCard({ price, loaded }: Props) {
  return (
    <Card title="Latest price" id="latest-title">
      {price ? (
        <>
          <p className="price-big">
            <span className="muted">XLM/USD</span> ${formatPrice(price.price)}
          </p>
          <dl className="facts">
            <div>
              <dt>Round</dt>
              <dd className="mono">{price.round}</dd>
            </div>
            <div>
              <dt>Payload</dt>
              <dd>
                <span className="badge">v{price.payload_version}</span>
              </dd>
            </div>
            <div>
              <dt>Ledger</dt>
              <dd className="mono">{price.ledger}</dd>
            </div>
            <div>
              <dt>Transaction</dt>
              <dd>
                <a className="mono" href={txUrl(price.tx_hash)} target="_blank" rel="noreferrer" title={price.tx_hash}>
                  {shorten(price.tx_hash, 8, 8)}
                </a>
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <p className="empty">{loaded ? "No prices indexed yet." : "Loading…"}</p>
      )}
    </Card>
  );
}
