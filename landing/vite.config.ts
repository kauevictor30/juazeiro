import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Images and GIFs come straight from docs/assets (served at /brand, /demo), so the repo keeps one copy.
// base "./" lets the build run under any path, e.g. GitHub Pages at /juazeiro/.
export default defineConfig({
  plugins: [react()],
  base: "./",
  publicDir: "../docs/assets",
  // Two pages: the landing (/) and the docs (/docs/), which bundles ../README.md and ../docs/*.md.
  build: { rollupOptions: { input: { main: "index.html", docs: "docs/index.html" } } },
  // On Render the landing and the API share an origin; in dev the live-price card reaches the local service.
  server: {
    host: "127.0.0.1",
    port: 5182,
    strictPort: true,
    fs: { allow: [".."] },
    proxy: { "/v1": process.env.JUAZEIRO_API ?? "http://localhost:8790" },
  },
});
