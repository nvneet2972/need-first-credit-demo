import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // Tests run lib/server code directly; outside Next's server bundle the
      // guard would throw, so use the no-op it resolves to on the server.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**", "e2e/**"],
    // Each DB test file boots its own PGlite and applies every migration; with
    // all files in parallel that can take longer than the 10 s default.
    hookTimeout: 60_000,
  },
});
