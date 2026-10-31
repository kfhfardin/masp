// Server-only distribution. Host adapters are packaged by packages/adapter/build.mjs.
import { build } from "esbuild"
import { copyFileSync, mkdirSync, rmSync } from "node:fs"

await build({
  entryPoints: ["src/cli.ts"], outfile: "dist/cli.js", bundle: true, format: "esm",
  platform: "node", target: "node22", external: ["better-sqlite3"], mainFields: ["module", "main"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  sourcemap: true, logLevel: "info",
})
mkdirSync("dist", { recursive: true })
copyFileSync("src/db/schema.sql", "dist/schema.sql")
// Generated output from older builds must not leak back into the server tarball.
rmSync("dist/adapters", { recursive: true, force: true })
