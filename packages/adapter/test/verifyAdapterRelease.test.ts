import { afterAll, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { verifyAdapterRelease } from "../src/install/runtime.js"

const temp = mkdtempSync(join(tmpdir(), "masp-release-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")
// A release as the installer leaves it: the package, its catalog and every file the catalog hashes.
function release(name: string, version: string, edit?: (dist: string) => void): string {
  const runtime = join(temp, name), root = join(runtime, "node_modules", "@kfhfardin", "masp-adapter"), dist = join(root, "dist")
  const files: Record<string, string> = {}, hosts: Record<string, Record<string, string>> = { opencode: {}, "claude-code": {}, codex: {} }
  for (const file of ["cli.js", "relay.js", "relay-engine.js"]) { mkdirSync(dist, { recursive: true }); writeFileSync(join(dist, file), `// ${name} ${file}\n`); files[file] = sha(join(dist, file)) }
  for (const [platform, entries] of Object.entries(hosts)) for (const file of ["hook.js"]) {
    mkdirSync(join(dist, "adapters", platform), { recursive: true })
    writeFileSync(join(dist, "adapters", platform, file), `// ${platform}\n`)
    entries[file] = sha(join(dist, "adapters", platform, file))
  }
  const entry = (platform: string) => ({ minimum: "1.0.0", tested: ["1.0.0"], files: hosts[platform] })
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@kfhfardin/masp-adapter", version }))
  writeFileSync(join(dist, "catalog.json"), JSON.stringify({ version, wire: "masp-schema-5", serverVersion: version, files, serverFiles: {}, hosts: { opencode: entry("opencode"), "claude-code": entry("claude-code"), codex: entry("codex") } }))
  edit?.(dist)
  return runtime
}

it("accepts a release whose package and every shipped file match its catalog, and nothing else", () => {
  const good = release("good", "0.11.5")
  expect(verifyAdapterRelease(good).version).toBe("0.11.5")
  expect(verifyAdapterRelease(good, { atLeast: "0.11.5", files: ["relay-engine.js"] }).version).toBe("0.11.5")
  expect(verifyAdapterRelease(good, { exact: verifyAdapterRelease(good) }).version).toBe("0.11.5")
  // one byte changed in the engine, or in a host file, after the catalog was written
  expect(() => verifyAdapterRelease(release("engine", "0.11.5", dist => appendFileSync(join(dist, "relay-engine.js"), " ")))).toThrow("hash mismatch")
  expect(() => verifyAdapterRelease(release("hook", "0.11.5", dist => appendFileSync(join(dist, "adapters", "codex", "hook.js"), " ")))).toThrow("hash mismatch")
  // a catalog that hides a file from hashing does not get that file loaded
  expect(() => verifyAdapterRelease(release("hidden", "0.11.5", dist => {
    const catalog = JSON.parse(readFileSync(join(dist, "catalog.json"), "utf8")) as { files: Record<string, string> }
    delete catalog.files["relay-engine.js"]
    writeFileSync(join(dist, "catalog.json"), JSON.stringify(catalog))
  }), { files: ["relay-engine.js"] })).toThrow("does not ship relay-engine.js")
  // a package that is not the adapter, or whose version differs from its catalog
  // the public name since 0.12.8, installed through an npm alias in the same folder, is the adapter too
  expect(verifyAdapterRelease(release("public", "0.12.9", dist => writeFileSync(join(dist, "..", "package.json"), JSON.stringify({ name: "@masp-ai/adapter", version: "0.12.9" })))).version).toBe("0.12.9")
  expect(() => verifyAdapterRelease(release("other", "0.11.5", dist => writeFileSync(join(dist, "..", "package.json"), JSON.stringify({ name: "@kfhfardin/masp", version: "0.11.5" }))))).toThrow("does not match its catalog")
  expect(() => verifyAdapterRelease(release("server", "0.12.9", dist => writeFileSync(join(dist, "..", "package.json"), JSON.stringify({ name: "@masp-ai/server", version: "0.12.9" }))))).toThrow("does not match its catalog")
  expect(() => verifyAdapterRelease(release("version", "0.11.5", dist => writeFileSync(join(dist, "..", "package.json"), JSON.stringify({ name: "@kfhfardin/masp-adapter", version: "0.11.6" }))))).toThrow("does not match its catalog")
  // an older release than the one running, or a different release than the installer's own
  expect(() => verifyAdapterRelease(release("older", "0.11.4"), { atLeast: "0.11.5" })).toThrow("older")
  expect(verifyAdapterRelease(release("newer", "0.11.6"), { atLeast: "0.11.5" }).version).toBe("0.11.6")
  expect(() => verifyAdapterRelease(release("foreign", "0.11.5"), { exact: verifyAdapterRelease(good) })).toThrow("does not match this installer")
  expect(() => verifyAdapterRelease(join(temp, "absent"))).toThrow()
})
