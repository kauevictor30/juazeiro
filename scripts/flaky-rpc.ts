/**
 * Failure-injection proxy for the Soroban RPC. Point the service at it with
 * JUAZEIRO_RPC_URL=http://localhost:8799 and control it while the service runs:
 *
 *   curl localhost:8799/__down        # every request fails (RPC outage)
 *   curl localhost:8799/__up          # back to normal
 *   curl "localhost:8799/__flaky?rate=0.5"   # 50% of requests fail with 503
 */
import { createServer } from "node:http";

const upstream = process.env.UPSTREAM_RPC ?? "https://soroban-testnet.stellar.org";
const port = Number(process.env.FLAKY_PORT ?? 8799);
let failRate = Number(process.env.FLAKY_FAIL_RATE ?? 0);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/__down") failRate = 1;
  else if (url.pathname === "/__up") failRate = 0;
  else if (url.pathname === "/__flaky") failRate = Number(url.searchParams.get("rate") ?? 0.5);
  if (url.pathname.startsWith("/__")) {
    console.log(`[flaky-rpc] failRate=${failRate}`);
    return res.end(`failRate=${failRate}\n`);
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString();
  const method = (() => {
    try {
      return JSON.parse(body).method as string;
    } catch {
      return "?";
    }
  })();

  if (Math.random() < failRate) {
    console.log(`[flaky-rpc] ✗ injected 503 for ${method}`);
    res.writeHead(503, { "content-type": "text/plain" });
    return res.end("injected failure");
  }

  try {
    const up = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body });
    res.writeHead(up.status, { "content-type": "application/json" });
    res.end(await up.text());
  } catch (err) {
    res.writeHead(502);
    res.end(String(err));
  }
}).listen(port, () => console.log(`[flaky-rpc] proxying ${upstream} on http://localhost:${port} (failRate=${failRate})`));
