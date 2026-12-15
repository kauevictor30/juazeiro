import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The backend sends no CORS headers, so the dev/preview servers proxy API calls to it.
const target = process.env.JUAZEIRO_API ?? "http://localhost:8790";
const proxy = { "/health": target, "/v1": target };

// Dev server at http://juazeiro.local:5181; the Docker image serves the build on :5180 (needs "127.0.0.1 juazeiro.local" in /etc/hosts, see README).
const local = { host: "127.0.0.1", port: 5181, strictPort: true, allowedHosts: ["juazeiro.local"], proxy };

export default defineConfig({
  plugins: [react()],
  server: local,
  preview: local,
});
