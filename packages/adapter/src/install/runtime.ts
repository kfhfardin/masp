import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { Catalog, type Catalog as CatalogType } from "../catalog.js"
import { atomicWrite, hash } from "./state.js"
import { isDowngrade } from "./policy.js"
import { findExecutable, run } from "./process.js"

export const adapterRoot = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp-adapter")
export const serverCli = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp", "dist", "cli.js")
export const releasesDir = (data: string) => join(data, "runtime", "releases")
// Since 0.12.8 the packages are published on the public npm registry as `@masp-ai/adapter` and `@masp-ai/server`. A release
// installs them through npm aliases under the folders 0.12.5 and earlier used (`node_modules/@kfhfardin/...`), so the
// launcher, the server process check and a running relay's self-upgrade find every release, old or new, at the same path.
// npm resolves an alias by its target, so the `@masp-ai` packages come from the public registry even where an old npm
// configuration still sends `@kfhfardin` to GitHub Packages. A kept release from before 0.12.8 carries the older names.
export const ADAPTER_PACKAGES = ["@masp-ai/adapter", "@kfhfardin/masp-adapter"]
// Relays from 0.12.5 and earlier move to a newly installed release only when its adapter package is named exactly
// `@kfhfardin/masp-adapter`; they refuse `@masp-ai/adapter` and the open session stays at INCOMPATIBLE_RELEASE until the host
// reconnects. So the installed copy carries the older name, which every release since 0.12.8 also accepts. Only that one
// field changes: the lockfile integrity and the catalog's file digests do not cover it. Returns whether it changed.
export const LEGACY_ADAPTER_NAME = "@kfhfardin/masp-adapter"
export function keepLegacyAdapterName(runtime: string): boolean {
  const file = join(adapterRoot(runtime), "package.json")
  const manifest = JSON.parse(readFileSync(file, "utf8")) as { name?: string }
  if (manifest.name === LEGACY_ADAPTER_NAME || !ADAPTER_PACKAGES.includes(manifest.name ?? "")) return false
  atomicWrite(file, JSON.stringify({ ...manifest, name: LEGACY_ADAPTER_NAME }, null, 2) + "\n")
  return true
}
export const SERVER_PACKAGES = ["@masp-ai/server", "@kfhfardin/masp"]

// Keeps only the releases named in `keep` (the committed one and the one before it, for a rollback) and removes the other
// directories directly under `<data>/runtime/releases`, each about 150 MB. Best effort: a release a running process still
// holds open cannot be removed on Windows and is left for the next upgrade. Returns the names removed.
export function pruneReleases(data: string, keep: string[]): string[] {
  const dir = releasesDir(data), kept = new Set(keep.map(path => resolve(path).toLowerCase())), removed: string[] = []
  if (!existsSync(dir)) return removed
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (!entry.isDirectory() || kept.has(resolve(path).toLowerCase())) continue
    try { rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); removed.push(entry.name) } catch { /* Still in use. */ }
  }
  return removed
}

// A managed release lives directly under `<data>/runtime/releases`; `state.json` naming anything else (a sibling tree, a
// nested directory, a path that climbs out) is not a release the installer committed, so nothing loads code from it.
// Real paths on both sides: a release reached through a symlink or junction is still that release.
export function withinReleases(runtime: string, releases: string, canonical: (path: string) => string): boolean {
  const [child, parent] = [resolve(canonical(runtime)), resolve(canonical(releases))]
  const [a, b] = process.platform === "win32" ? [dirname(child).toLowerCase(), parent.toLowerCase()] : [dirname(child), parent]
  return a === b && child !== parent
}

export interface ReleaseExpectation {
  // The release must be exactly this catalog (the installer's own).
  exact?: CatalogType
  // The release must not be older than this version (a running relay never moves backwards).
  atLeast?: string
  // These files must be listed, and so hashed, in the release's catalog.
  files?: string[]
}

// The adapter package of a release, checked before any of its code runs: the package name and version match its own
// catalog and the sha256 of every file the catalog lists matches, the same check the installer makes when it stages a
// release. Returns the verified catalog.
export function verifyAdapterRelease(runtime: string, expectation: ReleaseExpectation = {}): CatalogType {
  const root = adapterRoot(runtime)
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string }
  const catalog = Catalog.parse(JSON.parse(readFileSync(join(root, "dist", "catalog.json"), "utf8")))
  if (!ADAPTER_PACKAGES.includes(manifest.name) || manifest.version !== catalog.version) throw new Error("Installed adapter release does not match its catalog")
  if (expectation.exact && (manifest.version !== expectation.exact.version || JSON.stringify(catalog) !== JSON.stringify(expectation.exact))) throw new Error("Staged adapter release does not match this installer")
  if (expectation.atLeast !== undefined && isDowngrade(expectation.atLeast, catalog.version)) throw new Error("Installed release is older than the running one")
  for (const file of expectation.files ?? []) if (!(file in catalog.files)) throw new Error(`Installed release does not ship ${file}`)
  for (const [platform, entry] of Object.entries(catalog.hosts)) for (const [file, digest] of Object.entries(entry.files)) {
    if (hash(readFileSync(join(root, "dist", "adapters", platform, file))) !== digest) throw new Error("Staged adapter hash mismatch")
  }
  for (const [file, digest] of Object.entries(catalog.files)) if (hash(readFileSync(join(root, "dist", file))) !== digest) throw new Error("Adapter executable hash mismatch")
  return catalog
}

function validate(runtime: string, expected: CatalogType, local: boolean): void {
  const catalog = verifyAdapterRelease(runtime, { exact: expected })
  if (local) {
    const server = JSON.parse(readFileSync(join(runtime, "node_modules", "@kfhfardin", "masp", "package.json"), "utf8")) as { name: string; version: string }
    if (!SERVER_PACKAGES.includes(server.name) || server.version !== expected.serverVersion) throw new Error("Staged server version mismatch")
    for (const [file, digest] of Object.entries(catalog.serverFiles)) if (hash(readFileSync(join(runtime, "node_modules", "@kfhfardin", "masp", "dist", file))) !== digest) throw new Error("Server executable hash mismatch")
    run(process.execPath, [serverCli(runtime), "verify-state", "--runtime-only"])
  }
}

export function stageRuntime(data: string, catalog: CatalogType, local: boolean): string {
  if (/[/\\]_npx[/\\]|[/\\]npm-cache[/\\]/i.test(process.execPath)) throw new Error("Install a durable Node runtime before setup")
  const target = join(releasesDir(data), `${catalog.version}${local ? "" : "-client"}`)
  if (existsSync(target)) { validate(target, catalog, local); return target }
  const npm = findExecutable("npm")
  if (!npm) throw new Error("npm is required for durable runtime installation")
  const stage = `${target}.stage-${process.pid}`
  mkdirSync(stage, { recursive: true, mode: 0o700 })
  atomicWrite(join(stage, "package.json"), JSON.stringify({ name: "masp-managed-runtime", private: true }))
  const packages = [`@kfhfardin/masp-adapter@npm:@masp-ai/adapter@${catalog.version}`, ...(local ? [`@kfhfardin/masp@npm:@masp-ai/server@${catalog.serverVersion}`] : [])]
  run(npm, ["install", "--prefix", realpathSync.native(stage), "--omit=dev", "--no-audit", "--no-fund", "--workspaces=false", ...packages], process.env, 300_000)
  keepLegacyAdapterName(stage)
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
// Only a release the installer committed under the managed runtime is loaded; state.json is data, not a code root.
if (!state || typeof state !== 'object' || typeof state.runtime !== 'string' || typeof state.server !== 'string' || typeof state.version !== 'string') throw Error('Invalid MASP installation state');
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const releases = fs.realpathSync.native(path.join(data, 'runtime', 'releases'));
const runtime = fs.realpathSync.native(state.runtime);
if (!same(path.dirname(runtime), releases) || same(runtime, releases)) throw Error('MASP installation state names a release outside the managed runtime');
process.env.MASP_DATA_DIR = data;
process.env.MASP_SERVER = state.server;
if (action.startsWith('codex-')) {
  process.env.MASP_CODEX_STORE = process.argv[3];
  process.env.MASP_RELAY_PLATFORM = 'codex';
}
const entry = path.join(runtime, 'node_modules', '@kfhfardin', 'masp-adapter', 'dist', entries[action]);
process.argv = [process.execPath, entry, ...(action === 'watch' ? ['watch'] : process.argv.slice(action.startsWith('codex-') ? 4 : 3))];
import(pathToFileURL(entry).href).catch(() => { process.stderr.write('[masp] launcher failed\\n'); process.exitCode = 1; });
`
  atomicWrite(file, source)
  return file
}
