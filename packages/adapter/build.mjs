import { build } from "esbuild"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))
const server = JSON.parse(readFileSync("../mainspace/package.json", "utf8"))
if (pkg.version !== server.version) throw new Error("Server and universal adapter must have matching versions")
await build({ entryPoints: ["src/cli.ts", "src/relay.ts", "src/relay-engine.ts"], outdir: "dist", bundle: true, platform: "node", format: "esm", target: "node22", mainFields: ["module", "main"], banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } })
const hosts = {}
for (const [platform, files, minimum, tested] of [
  ["opencode", ["index.js"], "2.2.0", ["2.2.0", "2.2.5"]],
  ["claude-code", ["hook.js"], "2.1.316", ["2.1.316"]],
  ["codex", ["hook.js", "binding.js"], "0.165.0", ["0.165.0-alpha.1.2", "0.166.0-alpha.5.1"]],
]) {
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
  hosts[platform] = { minimum, maximumMajor: 2, tested, files: hashes }
}
const files = Object.fromEntries(["cli.js", "relay.js", "relay-engine.js"].map(file => [file, createHash("sha256").update(readFileSync(join("dist", file))).digest("hex")]))
const serverFiles = Object.fromEntries(["cli.js", "schema.sql"].map(file => [file, createHash("sha256").update(readFileSync(join("../mainspace/dist", file))).digest("hex")]))
writeFileSync("dist/catalog.json", JSON.stringify({ version: pkg.version, serverVersion: server.version, wire: "masp-schema-5", files, serverFiles, hosts }, null, 2) + "\n")
