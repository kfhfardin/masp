// Bundles the plugin into one file so OpenCode can load it with no dependencies to install.
// @masp/shared and zod are inlined; node builtins stay external. @opencode/plugin is imported for types only; listing it
// external keeps a value import from it, if one is ever added, out of the bundle rather than inlining OpenCode's SDK.
// tsc -b runs first and emits dist/*.d.ts; this replaces dist/index.js with the bundle.
import { build } from "esbuild"

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["@opencode/plugin", "node:*"],
  sourcemap: true,
  logLevel: "info",
})
