import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Images and GIFs come straight from docs/assets (served at /brand, /demo), so the repo keeps one copy.
// base "./" lets the build run under any path, e.g. GitHub Pages at /juazeiro/.
export default defineConfig({
  plugins: [react()],
  base: "./",
  publicDir: "../docs/assets",
  server: { host: "127.0.0.1", port: 5182, strictPort: true },
});
