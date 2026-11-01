import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync } from "node:fs"
import { join, resolve } from "node:path"
import { Catalog, type Catalog as CatalogType } from "../catalog.js"
import { atomicWrite, hash } from "./state.js"
import { findExecutable, run } from "./process.js"

export const adapterRoot = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp-adapter")
export const serverCli = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp", "dist", "cli.js")

function validate(runtime: string, expected: CatalogType, local: boolean): void {
  const root = adapterRoot(runtime)
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string }
  const catalog = Catalog.parse(JSON.parse(readFileSync(join(root, "dist", "catalog.json"), "utf8")))
  if (manifest.name !== "@kfhfardin/masp-adapter" || manifest.version !== expected.version || JSON.stringify(catalog) !== JSON.stringify(expected)) throw new Error("Staged adapter release does not match this installer")
  for (const [platform, entry] of Object.entries(catalog.hosts)) for (const [file, digest] of Object.entries(entry.files)) {
    if (hash(readFileSync(join(root, "dist", "adapters", platform, file))) !== digest) throw new Error("Staged adapter hash mismatch")
  }
  for (const [file, digest] of Object.entries(catalog.files)) if (hash(readFileSync(join(root, "dist", file))) !== digest) throw new Error("Adapter executable hash mismatch")
  if (local) {
    const server = JSON.parse(readFileSync(join(runtime, "node_modules", "@kfhfardin", "masp", "package.json"), "utf8")) as { name: string; version: string }
    if (server.name !== "@kfhfardin/masp" || server.version !== expected.serverVersion) throw new Error("Staged server version mismatch")
    for (const [file, digest] of Object.entries(catalog.serverFiles)) if (hash(readFileSync(join(runtime, "node_modules", "@kfhfardin", "masp", "dist", file))) !== digest) throw new Error("Server executable hash mismatch")
    run(process.execPath, [serverCli(runtime), "verify-state", "--runtime-only"])
  }
}

export function stageRuntime(data: string, catalog: CatalogType, local: boolean): string {
  if (/[/\\]_npx[/\\]|[/\\]npm-cache[/\\]/i.test(process.execPath)) throw new Error("Install a durable Node runtime before setup")
  const target = join(data, "runtime", "releases", `${catalog.version}${local ? "" : "-client"}`)
  if (existsSync(target)) { validate(target, catalog, local); return target }
  const npm = findExecutable("npm")
  if (!npm) throw new Error("npm is required for durable runtime installation")
  const stage = `${target}.stage-${process.pid}`
  mkdirSync(stage, { recursive: true, mode: 0o700 })
  atomicWrite(join(stage, "package.json"), JSON.stringify({ name: "masp-managed-runtime", private: true }))
  const packages = [`@kfhfardin/masp-adapter@${catalog.version}`, ...(local ? [`@kfhfardin/masp@${catalog.serverVersion}`] : [])]
  run(npm, ["install", "--prefix", realpathSync.native(stage), "--omit=dev", "--no-audit", "--no-fund", "--workspaces=false", ...packages], process.env, 300_000)
  validate(stage, catalog, local)
  const lock = JSON.parse(readFileSync(join(stage, "package-lock.json"), "utf8")) as { packages: Record<string, { integrity?: string }> }
  for (const name of ["masp-adapter", ...(local ? ["masp"] : [])]) if (!lock.packages[`node_modules/@kfhfardin/${name}`]?.integrity) throw new Error(`Missing installed package integrity: @kfhfardin/${name}`)
  atomicWrite(join(stage, "integrity.json"), JSON.stringify({ lockHash: hash(readFileSync(join(stage, "package-lock.json"))), version: catalog.version }))
  renameSync(stage, target)
  return target
}

export function verifyRuntime(runtime: string, catalog: CatalogType, local: boolean): void { validate(runtime, catalog, local) }

export function installLauncher(data: string): string {
  const file = join(data, "runtime", "adapter-launcher.cjs")
  const source = `const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const data = ${JSON.stringify(resolve(data))};
const state = JSON.parse(fs.readFileSync(path.join(data, 'install', 'state.json'), 'utf8'));
const action = process.argv[2];
const entries = { hook: 'adapters/claude-code/hook.js', relay: 'relay.js', 'codex-hook': 'adapters/codex/hook.js', 'codex-relay': 'relay.js', watch: 'cli.js', cli: 'cli.js' };
if (!Object.hasOwn(entries, action)) throw Error('Unknown MASP launcher action');
process.env.MASP_DATA_DIR = data;
process.env.MASP_SERVER = state.server;
if (action.startsWith('codex-')) {
  process.env.MASP_CODEX_STORE = process.argv[3];
  process.env.MASP_RELAY_PLATFORM = 'codex';
}
const entry = path.join(state.runtime, 'node_modules', '@kfhfardin', 'masp-adapter', 'dist', entries[action]);
process.argv = [process.execPath, entry, ...(action === 'watch' ? ['watch'] : process.argv.slice(action.startsWith('codex-') ? 4 : 3))];
import(pathToFileURL(entry).href).catch(() => { process.stderr.write('[masp] launcher failed\\n'); process.exitCode = 1; });
`
  atomicWrite(file, source)
  return file
}

export function runtimeVersions(data: string): string[] {
  const dir = join(data, "runtime", "releases")
  return existsSync(dir) ? readdirSync(dir).filter(name => !name.includes(".stage-")) : []
}
