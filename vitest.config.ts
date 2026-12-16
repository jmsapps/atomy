import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "fixtures/vite-react-app/src/**/*.test.ts", "tests/unit/**/*.test.ts"],
    environment: "node",
    reporters: ["default"],
    // Vite's resolver does not yet know node:sqlite as a builtin.
    server: { deps: { external: [/node:sqlite/] } },
  },
});
