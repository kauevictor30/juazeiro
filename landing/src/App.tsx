import type { ReactNode } from "react";
import {
  CONTRACT_ID,
  CONTRACT_URL,
  DEMOS,
  MAINNET_CALLS,
  MAINNET_DOC,
  MODULES,
  RELEASE,
  REPO,
  STATS,
  STEPS,
  VIDEO,
  WASM_HASH,
  short,
} from "./content";

function Section({ id, title, sub, children }: { id: string; title: string; sub: ReactNode; children: ReactNode }) {
  return (
    <section id={id}>
      <h2>{title}</h2>
      <p className="sub">{sub}</p>
      {children}
    </section>
  );
}

function Nav() {
  return (
    <nav>
      <img src="brand/juazeiro-mark.svg" alt="Juazeiro" className="nav-mark" />
      <div className="links">
        <a href="#how">How it works</a>
        <a href="#demo">Demo</a>
        <a href="#mainnet">Mainnet</a>
        <a href="#start">Quick start</a>
        <a href={REPO}>GitHub</a>
        <a href="app/">Dashboard</a>
      </div>
    </nav>
  );
}

const GUARD_LOG = [
  { t: "16:00:21", level: "warn", text: "[guard] WRITES PAUSED: on-chain WASM differs from artifacts" },
  { t: "16:00:22", level: "warn", text: "[artifacts] artifact changed, hot-swapping without restart" },
  { t: "16:00:22", level: "info", text: "[guard] WRITES ENABLED: ledger matches artifacts" },
];

function Hero() {
  return (
    <header className="hero">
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
      <div className="terminal" aria-label="Upgrade Guard log during an in-place upgrade">
        {GUARD_LOG.map((l, i) => (
          <div key={i} className={`log log-${l.level}`}>
            <span className="log-t">{l.t}</span> {l.level} {l.text}
          </div>
        ))}
      </div>
      <p className="lead">
        An XLM/USD oracle relayer and event indexer for Soroban. It publishes through <code>upgrade</code> and
        redeploys, never sends a round twice, and serves a SEP-40 feed other contracts can read.
      </p>
      <div className="cta">
        <a className="btn primary" href="app/">Open the dashboard</a>
        <a className="btn" href={VIDEO}>▶ Watch the demo</a>
        <a className="btn" href={REPO}>View on GitHub</a>
      </div>
      <p className="quote">
        The juazeiro is the caatinga tree that stays green through the drought. <a href={RELEASE}>Release v1.0.0</a>
      </p>
      <div className="shot">
        <img src="demo/dashboard.png" alt="Juazeiro dashboard: Upgrade Guard, latest XLM/USD price and price history" />
      </div>
    </header>
  );
}

export function App() {
  return (
    <div className="wrap">
      <Nav />
      <Hero />

      <Section
        id="problem"
        title="The problem"
        sub="A Soroban contract can be upgraded in place or redeployed under a new ID. The backend writing to it usually doesn't notice: it keeps signing against code that no longer exists, sends duplicates after a crash, and splits its history in two after a redeploy."
      >
        <div className="stats">
          {STATS.map((s) => (
            <div className="stat" key={s.label}>
              <b>{s.value}</b>
              <span>{s.label}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section
        id="how"
        title="How it works"
        sub={
          <>
            Small, single-purpose modules. No contract ID is hardcoded: everything is resolved from{" "}
            <code>caatinga.artifacts.json</code>, hot-reloaded while the service runs.
          </>
        }
      >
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

      <Section
        id="demo"
        title="See it survive"
        sub={
          <>
            Real runs on Stellar testnet, recorded from the terminal. Full walkthrough on <a href={VIDEO}>YouTube</a>.
          </>
        }
      >
        <div className="demo">
          {DEMOS.map((d) => (
            <figure key={d.src}>
              <img src={d.src} alt={d.alt} loading="lazy" />
              <figcaption>{d.caption}</figcaption>
            </figure>
          ))}
        </div>
      </Section>

      <Section
        id="mainnet"
        title="On Stellar mainnet"
        sub={
          <>
            The oracle runs on mainnet, and every write was made from the dashboard with a browser wallet. Details for
            each call, with file and line, in <a href={MAINNET_DOC}>MAINNET.md</a>.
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
              <span>SEP-40</span>
            </div>
            <div className="kv">
              <span>Network</span>
              <span>Public Global Stellar Network</span>
            </div>
          </div>
          <div className="card">
            {MAINNET_CALLS.map((c) => (
              <div className="kv" key={c.fn}>
                <span><code>{c.fn}</code></span>
                <a className="mono" href={c.url}>{short(c.tx)}</a>
              </div>
            ))}
          </div>
        </div>
      </Section>

      <Section id="start" title="Quick start" sub="Read-only against the deployed contract: no keys, nothing written on-chain. Needs Node 22+.">
        <pre>
          <code>
            {`git clone ${REPO} && cd juazeiro
npm ci && npm --prefix web ci && npm --prefix web run build
JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   `}
            <span className="c"># http://localhost:8790</span>
            {`

curl localhost:8790/health
curl localhost:8790/v1/prices/latest`}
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

      <footer>
        <span>
          Built with <a href="https://caatinga.xyz">Caatinga</a> for Ship It · from the Nordeste of Brazil 🌳
        </span>
        <span>
          <a href={REPO}>GitHub</a> · <a href={`${REPO}/blob/main/LICENSE`}>MIT</a>
        </span>
      </footer>
    </div>
  );
}
