// Bundles the server into dist/cli.js so the published package has one runtime dependency: better-sqlite3
// (native, cannot be bundled). @masp/shared, hono, @hono/node-server, zod and jsonc-parser are inlined. tsc -b
// runs first for type checking and .d.ts output; this replaces dist/cli.js with the bundle, copies schema.sql
// next to it, and ships every adapter inside dist/adapters/ so `masp setup` needs no second package.
import { build } from "esbuild"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["better-sqlite3"],
  // Prefer ESM entry points: jsonc-parser's "main" is a UMD wrapper with a dynamic require the bundler cannot follow.
  mainFields: ["module", "main"],
  // esbuild keeps the entry point's own shebang on line 1; this goes right after it.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  sourcemap: true,
  logLevel: "info",
})

mkdirSync("dist", { recursive: true })
copyFileSync("src/db/schema.sql", "dist/schema.sql")

// Every adapter ships inside this package under dist/adapters/<platform>/ so one tarball installs everything.
const pluginSrc = join("..", "adapters", "opencode", "dist")
if (!existsSync(join(pluginSrc, "index.js"))) {
  throw new Error("packages/adapters/opencode must be built before packages/mainspace (npm run build at the root does this)")
}
const pluginVersion = JSON.parse(readFileSync(join("..", "adapters", "opencode", "package.json"), "utf8")).version
mkdirSync("dist/adapters/opencode", { recursive: true })
for (const f of ["index.js", "index.js.map", "index.d.ts"]) copyFileSync(join(pluginSrc, f), join("dist/adapters/opencode", f))
writeFileSync(
  "dist/adapters/opencode/package.json",
  JSON.stringify(
    {
      name: "opencode-masp",
      version: pluginVersion,
      description: "OpenCode plugin for MASP (bundled copy installed by `masp setup`).",
      type: "module",
      exports: { ".": { types: "./index.d.ts", import: "./index.js" } },
      dependencies: { "@opencode/plugin": "^2.2.0" },
    },
    null,
    2,
  ) + "\n",
)

const hookSrc = join("..", "adapters", "claude-code", "dist")
if (!existsSync(join(hookSrc, "hook.js"))) {
  throw new Error("packages/adapters/claude-code must be built before packages/mainspace (npm run build at the root does this)")
}
mkdirSync("dist/adapters/claude-code", { recursive: true })
for (const f of ["hook.js", "hook.js.map"]) copyFileSync(join(hookSrc, f), join("dist/adapters/claude-code", f))
