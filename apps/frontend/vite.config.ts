import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => ({
  // Playground builds (`vite build --mode playground`) are served from
  // GitHub Pages under a repository sub-path; production keeps the default "/".
  base: mode === "playground" ? "/observable/" : "/",
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    // SQLite Wasm supplies its own ESM/Wasm loader and must not be pre-bundled
    // by Vite's dependency scanner.
    exclude: ["@sqlite.org/sqlite-wasm"],
  },
  server: {
    port: 5173,
    // The playground build must never depend on a live backend (it has none on
    // GitHub Pages). Proxying is dev-only tooling for the production runtime.
    proxy:
      mode === "playground"
        ? undefined
        : {
            // Mirrors the `location ^~ /v1/...` prefix blocks in apps/frontend/nginx.conf
            // (production) one-for-one, in the same order they appear there — these
            // must stay scoped exactly to their service's routes and precede the
            // generic "/v1" fallback below, or they get silently swallowed by it.
            // Keep this list in sync whenever nginx.conf gains or moves a route.
            "/v1/auth/": { target: "http://localhost:4319", changeOrigin: true },
            "/v1/admin/alerts": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/admin/members": { target: "http://localhost:4319", changeOrigin: true },
            "/v1/tokens": { target: "http://localhost:4319", changeOrigin: true },
            "/v1/config": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/tenants": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/deployments": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/change-freezes": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/events/changes": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/schemas": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/saved-views": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/dashboards": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/alerts": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/slos": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/notifications": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/cost/": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/response/": { target: "http://localhost:4324", changeOrigin: true },
            "/v1/incidents": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/objectives": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/guidance/": { target: "http://localhost:4322", changeOrigin: true },
            "/v1/catalog/": { target: "http://localhost:4325", changeOrigin: true },
            "/v1": { target: "http://localhost:8090", changeOrigin: true },
          },
  },
  test: {
    environment: "jsdom",
    // One jsdom per worker instead of one per file: 111 jsdom set-ups were
    // ~57% of the run (56s -> 15s on 4 vCPU). Files stay isolated in their
    // own VM context. Tests must not replace `window` itself (it is
    // non-configurable there); stub its members instead.
    pool: "vmThreads",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"],
  },
}));
