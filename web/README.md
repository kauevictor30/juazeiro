# Juazeiro dashboard

React + TypeScript dashboard for the Juazeiro oracle relayer and indexer: Upgrade Guard state, latest price, price chart, contract lineage, relayer jobs and a manual round submission form.

## Run

Map the local domain once:

```bash
echo "127.0.0.1 juazeiro.local" | sudo tee -a /etc/hosts
```

Always on (Docker, restarts with the machine): the image builds the bundle and serves it with nginx, which proxies the API to the backend on the host.

```bash
cd web && docker compose -p juazeiro up -d --build    # http://juazeiro.local:5180
```

Development (hot reload):

```bash
cd web && npm install && npm run dev       # http://juazeiro.local:5181
```

The backend must be running on `http://localhost:8790`. The backend sends no CORS headers, so the Vite dev and preview servers proxy `/health` and `/v1` to it. To point at another backend:

```bash
JUAZEIRO_API=http://host:port npm run dev
```

Scripts: `dev`, `build`, `preview`, `typecheck`.

## Notes

- `/health` is polled every 2s, everything else every 5s. If the service is unreachable a banner appears and the last good data stays on screen.
- Prices are integer strings with 7 decimals and are formatted with string math (no float parsing for display).
- The production build (`dist/`) is static and needs a reverse proxy for `/health` and `/v1`: `nginx.conf` does that in the Docker image, and `npm run preview` includes the same proxy.
- The backend stays on the host, not in the container, because it signs with the Stellar CLI keystore.
