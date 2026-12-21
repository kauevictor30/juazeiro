import { useEffect, useState, type ReactNode } from "react";
import {
  COMPARISON,
  CONTRACT_ID,
  CONTRACT_URL,
  DEMOS,
  DOCS,
  docUrl,
  FLOW,
  MAINNET_CALLS,
  MAINNET_DOC,
  MODULES,
  RELEASE,
  REPO,
  STATS,
  STEPS,
  TIMELINE,
  VIDEO,
  WASM_HASH,
  short,
} from "./content";

// The public instance on Render: the dashboard lives at /app/ (npm run build:site). Absolute, so it works from the
// dev server and from any other host the landing is published on.
const DASHBOARD = "https://juazeiro.onrender.com/app/";

function Section({ id, kicker, title, children }: { id: string; kicker: string; title: ReactNode; children: ReactNode }) {
  return (
    <section id={id}>
      <h2>{kicker}</h2>
      <p className="sub">{title}</p>
      {children}
    </section>
  );
}

function Nav() {
  return (
    <nav className="nav">
      <div className="wrap nav-inner">
        <a href="#top" className="nav-brand">
          <img src="brand/juazeiro-mark.svg" alt="" />
          <span>Juazeiro</span>
        </a>
        <div className="links">
          <a href="#why">Why</a>
          <a href="#how">How it works</a>
          <a href="#demo">Demo</a>
          <a href="#mainnet">Mainnet</a>
          <a href="docs/">Docs</a>
          <a href={REPO}>GitHub</a>
          <a className="btn btn-sm primary" href={DASHBOARD}>Dashboard</a>
        </div>
      </div>
    </nav>
  );
}

const GUARD_LOG = [
  { t: "16:00:20", level: "info", text: "[relayer] round:179683200 confirmed" },
  { t: "16:00:21", level: "warn", text: "[guard] WRITES PAUSED: on-chain WASM differs from artifacts" },
  { t: "16:00:22", level: "warn", text: "[artifacts] artifact changed, hot-swapping without restart" },
  { t: "16:00:22", level: "info", text: "[guard] WRITES ENABLED: ledger matches artifacts" },
  { t: "16:00:23", level: "info", text: "[relayer] round:179683201 confirmed (payload v2)" },
];

/** Replays the upgrade log line by line, then starts over: the hero shows the guard doing its job. */
function Terminal() {
  const [shown, setShown] = useState(GUARD_LOG.length);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setShown(0);
    const id = setInterval(() => setShown((n) => (n >= GUARD_LOG.length + 3 ? 0 : n + 1)), 900);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="terminal" role="img" aria-label="Upgrade Guard log during an in-place upgrade: writes pause, artifacts hot-swap, writes resume">
      <div className="term-bar">
        <i />
        <i />
        <i />
        <span>juazeiro · service</span>
      </div>
      <div className="term-body" aria-hidden="true">
        {GUARD_LOG.slice(0, shown).map((l, i) => (
          <div key={i} className={`log log-${l.level}`}>
            <span className="log-t">{l.t}</span> {l.level.padEnd(4)} {l.text}
          </div>
        ))}
        <span className="cursor" />
      </div>
    </div>
  );
}

interface Latest {
  price: string;
  tx_hash: string;
  ledger: number;
}

/** Latest XLM/USD from the service's own API; hidden when there is no API next to the page (e.g. static hosting). */
function LivePrice() {
  const [latest, setLatest] = useState<Latest | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("v1/prices/latest")
        .then((r) => (r.ok ? r.json() : null))
        .then((j: Latest | null) => {
          if (alive && j) setLatest(j);
        })
        .catch(() => undefined);
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  if (!latest) return null;
  return (
    <a className="live" href={`https://stellar.expert/explorer/public/tx/${latest.tx_hash}`}>
      <span className="dot" />
      <span className="live-label">XLM/USD on mainnet</span>
      <b>${(Number(latest.price) / 1e7).toFixed(4)}</b>
      <span className="live-meta">ledger {latest.ledger.toLocaleString("en-US")}</span>
    </a>
  );
}

function Hero() {
  return (
    <header className="hero" id="top">
      <span className="pill">
        <span className="dot" />
        Live on Stellar mainnet · v1.0.0
      </span>
      <h1 className="hero-logo">
        <img src="brand/juazeiro-horizontal-dark.svg" alt="Juazeiro: Oracle for Stellar" />
      </h1>
      <p className="tagline">
        Keeps writing while its Soroban contract is <em>upgraded</em>.
      </p>
      <p className="lead">
        An XLM/USD oracle relayer and event indexer for Soroban. It publishes through <code>upgrade</code> and
        redeploys, never sends a round twice, and serves a SEP-40 feed other contracts can read.
      </p>
      <div className="cta">
        <a className="btn primary" href={DASHBOARD}>Open the dashboard</a>
        <a className="btn" href={VIDEO}>▶ Watch the demo</a>
        <a className="btn" href={REPO}>View on GitHub</a>
      </div>
      <LivePrice />
      <Terminal />
    </header>
  );
}

function Why() {
  return (
    <Section
      id="why"
      kicker="Why"
      title="A contract upgrade is routine on Soroban. For the backend that writes to it, it's an outage."
    >
      <div className="stats">
        {STATS.map((s) => (
          <div className="stat" key={s.label}>
            <b>{s.value}</b>
            <span>{s.label}</span>
          </div>
        ))}
      </div>
      <div className="compare" role="table" aria-label="A plain relayer compared with Juazeiro">
        <div className="compare-row compare-head" role="row">
          <span role="columnheader">When…</span>
          <span role="columnheader">A plain relayer</span>
          <span role="columnheader">Juazeiro</span>
        </div>
        {COMPARISON.map((c) => (
          <div className="compare-row" role="row" key={c.moment}>
            <span role="cell" className="moment">{c.moment}</span>
            <span role="cell" className="bad">{c.without}</span>
            <span role="cell" className="good">{c.with}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function How() {
  return (
    <Section
      id="how"
      kicker="How it works"
      title={
        <>
          Every write goes through the guard. No contract ID is hardcoded: all of them come from{" "}
          <code>caatinga.artifacts.json</code>, hot-reloaded while the service runs.
        </>
      }
    >
      <ol className="flow">
        {FLOW.map((f, i) => (
          <li key={f.name} className={f.name === "Upgrade Guard" ? "flow-guard" : undefined}>
            <span className="flow-n">{String(i + 1).padStart(2, "0")}</span>
            <b>{f.name}</b>
            <span>{f.detail}</span>
          </li>
        ))}
      </ol>
      <div className="grid">
        {MODULES.map((m) => (
          <div className="card" key={m.title}>
            <span className="tag">{m.path}</span>
            <h3>{m.title}</h3>
            <p>{m.text}</p>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Upgrade() {
  return (
    <Section id="upgrade" kicker="Anatomy of an upgrade" title="Two seconds, zero restarts, zero lost rounds.">
      <ol className="timeline">
        {TIMELINE.map((s, i) => (
          <li key={i} className={`tl-${s.state}`}>
            <span className="tl-t">{s.t}</span>
            <b>{s.title}</b>
            <span>{s.text}</span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Demo() {
  const [active, setActive] = useState(0);
  const demo = DEMOS[active]!;
  return (
    <Section
      id="demo"
      kicker="See it survive"
      title={
        <>
          Real runs on Stellar testnet, recorded from the terminal. Full walkthrough on <a href={VIDEO}>YouTube</a>.
        </>
      }
    >
      <div className="tabs" role="tablist" aria-label="Demo scenarios">
        {DEMOS.map((d, i) => (
          <button
            key={d.src}
            type="button"
            role="tab"
            aria-selected={i === active}
            className={i === active ? "tab active" : "tab"}
            onClick={() => setActive(i)}
          >
            {d.alt}
          </button>
        ))}
      </div>
      <figure className="demo-view" role="tabpanel">
        <img src={demo.src} alt={demo.alt} />
        <figcaption>{demo.caption}</figcaption>
      </figure>
    </Section>
  );
}

function Mainnet() {
  return (
    <Section
      id="mainnet"
      kicker="On Stellar mainnet"
      title={
        <>
          Deployed on mainnet, and every write was made from the dashboard with a browser wallet. File and line for each
          call in <a href={MAINNET_DOC}>MAINNET.md</a>.
        </>
      }
    >
      <div className="chain">
        <div className="card">
          <div className="kv">
            <span>Contract</span>
            <a className="mono" href={CONTRACT_URL}>{short(CONTRACT_ID)}</a>
          </div>
          <div className="kv">
            <span>WASM hash</span>
            <code>{short(WASM_HASH)}</code>
          </div>
          <div className="kv">
            <span>Interface</span>
            <span>SEP-40 · lastprice · price · prices</span>
          </div>
          <div className="kv">
            <span>Roles</span>
            <span>admin · relayer · pause</span>
          </div>
        </div>
        <div className="card">
          {MAINNET_CALLS.map((c) => (
            <div className="kv" key={c.fn}>
              <code className="fn">{c.fn}()</code>
              <a className="mono" href={c.url}>{short(c.tx)} ↗</a>
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}

function QuickStart() {
  return (
    <Section id="start" kicker="Quick start" title="Read-only against the deployed contract: no keys, nothing written on-chain.">
      <pre>
        <code>
          {`git clone ${REPO} && cd juazeiro
npm ci && npm --prefix web ci && npm --prefix web run build
JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   `}
          <span className="c"># http://localhost:8790</span>
        </code>
      </pre>
      <ol className="steps">
        {STEPS.map((s) => (
          <li key={s.title}>
            <b>{s.title}</b>
            <br />
            <span>
              {s.text} <code>{s.code}</code>
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Docs() {
  return (
    <Section id="docs" kicker="Documentation" title="Everything behind the demo, written down in the repository.">
      <div className="grid">
        {DOCS.map((d) => (
          <a className="card doc-card" key={d.file} href={docUrl(d.slug)}>
            <span className="tag">{d.file}</span>
            <h3>{d.title} →</h3>
            <p>{d.text}</p>
          </a>
        ))}
      </div>
    </Section>
  );
}

export function App() {
  return (
    <>
      <Nav />
      <div className="wrap">
        <Hero />
        <Why />
        <How />
        <Upgrade />
        <Demo />
        <Mainnet />
        <QuickStart />
        <Docs />
        <aside className="closing">
          <img src="brand/juazeiro-mark.svg" alt="" />
          <p>
            The juazeiro is the caatinga tree that stays green through the drought.
            <br />
            <b>This service stays writable through contract upgrades.</b>
          </p>
          <div className="cta">
            <a className="btn primary" href={DASHBOARD}>Open the dashboard</a>
            <a className="btn" href={RELEASE}>Release v1.0.0</a>
          </div>
        </aside>
        <footer>
          <span>
            Built with <a href="https://caatinga.xyz">Caatinga</a> for Ship It · from the Nordeste of Brazil 🌳
          </span>
          <span>
            <a href={REPO}>GitHub</a> · <a href={`${REPO}/blob/main/LICENSE`}>MIT</a>
          </span>
        </footer>
      </div>
    </>
  );
}
