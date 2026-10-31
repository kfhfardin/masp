import { build } from "esbuild"
await build({ entryPoints: ["src/hook.ts", "src/binding.ts"], outdir: "dist", bundle: true, platform: "node", format: "esm", target: "node22" })
