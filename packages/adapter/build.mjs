import { build } from "esbuild"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))
const server = JSON.parse(readFileSync("../mainspace/package.json", "utf8"))
if (pkg.version !== server.version) throw new Error("Server and universal adapter must have matching versions")
await build({ entryPoints: ["src/cli.ts", "src/relay.ts", "src/relay-engine.ts"], outdir: "dist", bundle: true, platform: "node", format: "esm", target: "node22", mainFields: ["module", "main"], banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } })
const hosts = {}
// The supported floor and the verified versions come from the one shared policy (packages/shared/src/hosts.ts).
const { HOST_SUPPORT } = await import("../shared/dist/index.js")
for (const [platform, files] of [
  ["opencode", ["index.js"]],
  ["claude-code", ["hook.js"]],
  ["codex", ["hook.js", "binding.js"]],
]) {
  const { minimum, tested } = HOST_SUPPORT[platform]
  const hashes = {}
  const dest = join("dist/adapters", platform)
  mkdirSync(dest, { recursive: true })
  for (const file of files) {
    const source = join("../adapters", platform, "dist", file)
    copyFileSync(source, join(dest, file))
    hashes[file] = createHash("sha256").update(readFileSync(source)).digest("hex")
  }
  if (platform === "opencode") {
    const text = JSON.stringify({ name: "masp-bundled-opencode", version: pkg.version, type: "module", exports: "./index.js", dependencies: { "@opencode/plugin": "^2.2.0" } }, null, 2) + "\n"
    writeFileSync(join(dest, "package.json"), text)
    hashes["package.json"] = createHash("sha256").update(text).digest("hex")
  }
  hosts[platform] = { minimum, tested: [...tested], files: hashes }
}
const files = Object.fromEntries(["cli.js", "relay.js", "relay-engine.js"].map(file => [file, createHash("sha256").update(readFileSync(join("dist", file))).digest("hex")]))
const serverFiles = Object.fromEntries(["cli.js", "schema.sql"].map(file => [file, createHash("sha256").update(readFileSync(join("../mainspace/dist", file))).digest("hex")]))
writeFileSync("dist/catalog.json", JSON.stringify({ version: pkg.version, serverVersion: server.version, wire: "masp-schema-5", files, serverFiles, hosts }, null, 2) + "\n")
