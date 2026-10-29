import { defineConfig } from "vitest/config"

// Two projects, two rules (HLD §17.1):
//  - "unit": one file per core function, under packages/*/test/, no approval needed.
//  - "integration": only under test-integration/, only files with an approved entry in TESTING.md.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/test/**/*.test.ts", "packages/adapters/*/test/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "integration",
          include: ["test-integration/**/*.test.ts"],
          environment: "node",
          testTimeout: 60_000,
        },
      },
    ],
  },
})
