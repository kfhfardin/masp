// Bundles the server into dist/cli.js so the published package has one runtime dependency: better-sqlite3
// (native, cannot be bundled). @masp/shared, hono, @hono/node-server and zod are inlined. tsc -b runs first for
// type checking and .d.ts output; this replaces dist/cli.js with the bundle and copies schema.sql next to it.
import { build } from "esbuild"
import { copyFileSync, mkdirSync } from "node:fs"

await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["better-sqlite3"],
  // esbuild keeps the entry point's own shebang on line 1; this goes right after it.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  sourcemap: true,
  logLevel: "info",
})

mkdirSync("dist", { recursive: true })
copyFileSync("src/db/schema.sql", "dist/schema.sql")
