import { fetchHealth, fetchJobs, fetchLatestPrice, fetchLineage, fetchPrices } from "./api";
import { GuardCard } from "./components/GuardCard";
import { Header } from "./components/Header";
import { JobsTable } from "./components/JobsTable";
import { LatestPriceCard } from "./components/LatestPriceCard";
import { LineageCard } from "./components/LineageCard";
import { PriceChart } from "./components/PriceChart";
import { SubmitRoundForm } from "./components/SubmitRoundForm";
import { WalletCard } from "./components/WalletCard";
import { useNow } from "./hooks/useNow";
import { usePolling } from "./hooks/usePolling";

export function App() {
  const now = useNow();
  const health = usePolling(fetchHealth, 2000);
  const latest = usePolling(fetchLatestPrice, 5000);
  const prices = usePolling(fetchPrices, 5000);
  const lineage = usePolling(fetchLineage, 5000);
  const jobs = usePolling(fetchJobs, 5000);

  const unreachable = [health, latest, prices, lineage, jobs].some((p) => p.error);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="shell">
        <Header health={health.data} />
        {unreachable && (
          <div className="banner" role="alert">
            <strong>Service unreachable.</strong> Showing the last data received. Retrying automatically.
          </div>
        )}
        <main id="main" className="grid">
          <GuardCard health={health.data} now={now} />
          <LatestPriceCard price={latest.data} loaded={latest.loaded} />
          <PriceChart events={prices.data} />
          <LineageCard lineage={lineage.data} />
          <JobsTable jobs={jobs.data} />
          <SubmitRoundForm readOnly={health.data?.guard === null} />
          <WalletCard health={health.data} />
        </main>
      </div>
    </>
  );
}
