// Bundles the hook into one file with no dependencies: Claude Code spawns `node ~/.masp/claude-code/hook.js`
// per event, and nothing may need installing next to it. @masp/adapter-core, @masp/shared and zod are inlined;
// only node builtins stay external. tsc -b runs first for types; this replaces dist/hook.js with the bundle.
import { build } from "esbuild"

await build({
  entryPoints: ["src/hook.ts"],
  outfile: "dist/hook.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["node:*"],
  banner: { js: "#!/usr/bin/env node" },
  sourcemap: true,
  logLevel: "info",
})
