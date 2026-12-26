import { spawn, execFile, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, delimiter, join } from "node:path"
import { tmpdir } from "node:os"
import { promisify } from "node:util"
import { installLauncher } from "../../packages/adapter/src/install/runtime.js"
import { readState, saveState } from "../../packages/adapter/src/install/state.js"
import { waitFor } from "./server.js"
import { patchHostConfig } from "../../packages/adapter/src/hosts/config.js"
import type { Platform } from "@masp/shared"

const root = process.cwd()
export const ADAPTER_CLI = join(root, "packages/adapter/dist/cli.js")
export const SERVER_CLI = join(root, "packages/mainspace/dist/cli.js")
export const VERSION = JSON.parse(readFileSync(join(root, "packages/adapter/package.json"), "utf8")).version as string
export interface CommandResult { code: number; out: string; err: string }

export function runNode(file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, input?: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { env, cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] })
    let out = "", err = ""
    let terminating = Promise.resolve()
    const timeout = setTimeout(() => {
      err += "\nFixture command exceeded its 240-second deadline"
      if (!child.pid) return
      if (process.platform === "win32") terminating = new Promise<void>(done => {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
        killer.once("exit", () => done()); killer.once("error", () => done())
      })
      else try { process.kill(-child.pid, "SIGKILL") } catch { /* Already exited. */ }
    }, 240_000)
    child.stdout.on("data", data => { out += String(data) })
    child.stderr.on("data", data => { err += String(data) })
    child.once("error", error => { clearTimeout(timeout); reject(error) })
    child.once("exit", async code => {
      clearTimeout(timeout)
      await terminating
      if (code) {
        const logs = join(cwd, "npm-cache", "_logs")
        if (existsSync(logs)) {
          const latest = readdirSync(logs).filter(name => name.endsWith(".log")).sort().at(-1)
          if (latest) err += "\n" + readFileSync(join(logs, latest), "utf8").split("\n").filter(line => /error|verbose exit|fetch manifest|http fetch/.test(line)).slice(-25).join("\n")
        }
      }
      resolve({ code: code ?? 1, out, err })
    })
    child.stdin.end(input)
  })
}

// A run that is killed or times out never reaches cleanupHome, and each fixture home holds a full install (tens of MB). The
// first fixture of a process removes `masp-universal-*` homes untouched for a day; a home in use is younger, and one that
// cannot be removed (a handle still open) is left for the next run.
let swept = false
function sweepStaleHomes(temp: string): void {
  if (swept) return
  swept = true
  const cutoff = Date.now() - 24 * 3_600_000
  for (const name of readdirSync(temp)) {
    if (!name.startsWith("masp-universal-")) continue
    const path = join(temp, name)
    try { if (statSync(path).mtimeMs < cutoff) rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* In use or already gone. */ }
  }
}

export function fixtureHome(): { home: string; env: NodeJS.ProcessEnv } {
  const temp = process.platform === "win32" && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Temp", "opencode") : tmpdir()
  mkdirSync(temp, { recursive: true })
  sweepStaleHomes(temp)
  const home = realpathSync.native(mkdtempSync(join(temp, process.env.MASP_NATIVE_SERVICES === "1" && process.platform !== "win32" ? "masp universal & % $ ü ' -" : "masp-universal-")))
  const bin = join(home, "bin")
  for (const dir of [bin, join(home, ".config"), join(home, "AppData/Roaming"), join(home, "AppData/Local")]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, "empty.npmrc"), "")
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key) && !["NODE_AUTH_TOKEN", "NPM_TOKEN", "GITHUB_TOKEN"].includes(key)))
  const env: NodeJS.ProcessEnv = {
    ...inherited, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData/Roaming"), LOCALAPPDATA: join(home, "AppData/Local"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"), XDG_CACHE_HOME: join(home, ".cache"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), MASP_DATA_DIR: join(home, ".masp"), MASP_SECRET_KEY: undefined, MASP_SERVER: undefined,
    OPENCODE_BIN: undefined, CLAUDE_BIN: undefined, CODEX_BIN: undefined, CODEX_HOME: join(home, ".codex"), CODEX_SQLITE_HOME: join(home, ".codex"), MASP_CODEX_STORE: undefined, MASP_RELAY_PLATFORM: undefined,
    npm_config_userconfig: join(home, ".npmrc"), npm_config_globalconfig: join(home, "empty.npmrc"), npm_config_cache: join(home, "npm-cache"),
    npm_config_ignore_scripts: "true", npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false",
    PATH: [bin, dirname(process.execPath), ...(process.platform === "win32" ? [join(process.env.SystemRoot!, "System32"), join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0")] : ["/usr/bin", "/bin"])].join(delimiter),
  }
  return { home, env }
}

// Serve only artifacts already present in the checkout. Dependencies are repacked from the
// installed target-platform packages, including the compiled SQLite addon. No registry proxying.
export async function localRegistry(home: string, releases: { name: string; version: string; source: string }[] = []): Promise<{ url: string; requests: string[]; pause(): void; resume(): void; close(): Promise<void> }> {
  const directory = join(home, "registry")
  mkdirSync(directory, { recursive: true })
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, { name?: string; version?: string }> }
  const sources = new Map<string, Map<string, string>>()
  for (const path of Object.keys(lock.packages)) {
    if (!path.includes("node_modules/")) continue
    const source = join(root, path)
    if (!existsSync(join(source, "package.json"))) continue
    const pkg = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as { name: string; version: string }
    const versions = sources.get(pkg.name) ?? new Map<string, string>()
    versions.set(pkg.version, source)
    sources.set(pkg.name, versions)
  }
  for (const [name, path] of [["@masp-ai/server", "mainspace"], ["@masp-ai/adapter", "adapter"]]) sources.set(name!, new Map([[VERSION, join(root, "packages", path!)]]))
  for (const release of releases) sources.get(release.name)!.set(release.version, release.source)
  const archives = new Map<string, Promise<Buffer>>()
  const ours = (name: string) => name === "@masp-ai/server" || name === "@masp-ai/adapter"
  const tar = promisify(execFile)
  let packing = 0
  const waiting: (() => void)[] = []
  const acquire = async () => {
    if (packing >= 2) await new Promise<void>(resolve => waiting.push(resolve))
    else packing++
  }
  const release = () => { const next = waiting.shift(); if (next) next(); else packing-- }
  const requests: string[] = []
  let url = ""
  let gate: Promise<void> | undefined
  let releaseGate: (() => void) | undefined
  const archive = (name: string, version: string, source: string): Promise<Buffer> => {
    const key = name + "@" + version
    const cached = archives.get(key)
    if (cached) return cached
    const pending = (async () => {
      await acquire()
      try {
        const target = join(directory, createHash("sha256").update(key).digest("hex").slice(0, 16))
        const pkg = join(target, "package")
        mkdirSync(pkg, { recursive: true })
        if (ours(name)) {
          cpSync(join(source, "package.json"), join(pkg, "package.json"))
          const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as { files: string[] }
          for (const file of manifest.files) if (existsSync(join(source, file))) {
            mkdirSync(dirname(join(pkg, file)), { recursive: true })
            cpSync(join(source, file), join(pkg, file), { recursive: true })
          }
        }
        const file = join(target, "package.tgz")
        // Windows' own tar: a GNU tar first on PATH (Git Bash) reads "C:" in a path as a remote host.
        await tar(process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar", ours(name)
          ? ["-czf", file, "-C", target, "package"]
          : ["-czf", file, "--exclude=node_modules", "-C", dirname(source), basename(source)], { windowsHide: true, timeout: 60_000 })
        return readFileSync(file)
      } finally {
        release()
      }
    })()
    archives.set(key, pending)
    return pending
  }
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent((req.url ?? "/").split("?")[0]!).slice(1)
      requests.push(path)
      if (gate) await gate
      if (path.startsWith("tar/")) {
        const key = path.slice(4)
        const split = key.lastIndexOf("@"), name = key.slice(0, split), version = key.slice(split + 1)
        const source = sources.get(name)?.get(version)
        if (!source) { res.writeHead(404).end(); return }
        const bytes = await archive(name, version, source)
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length }).end(bytes); return
      }
      const candidates = sources.get(path)
      if (!candidates) { res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not mirrored"}'); return }
      const versions: Record<string, unknown> = {}
      for (const [version, source] of candidates) {
        const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as Record<string, unknown>
        const integrity = ours(path) ? "sha512-" + createHash("sha512").update(await archive(path, version, source)).digest("base64") : undefined
        versions[version] = { ...manifest, dist: { tarball: url + "/tar/" + encodeURIComponent(path + "@" + version), ...(integrity ? { integrity } : {}) } }
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: path, "dist-tags": { latest: [...candidates.keys()].at(-1) }, versions }))
    } catch (error) { res.writeHead(500).end(String(error)) }
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Registry did not bind")
  url = `http://127.0.0.1:${address.port}`
  return { url, requests, pause() { gate = new Promise(resolve => { releaseGate = resolve }) }, resume() { releaseGate?.(); gate = undefined }, close: async () => {
    await new Promise<void>(resolve => { releaseGate?.(); server.closeAllConnections(); server.close(() => resolve()) })
    await Promise.allSettled(archives.values())
  } }
}

export function versionedRelease(home: string, version: string): { name: string; version: string; source: string }[] {
  return [["@masp-ai/server", "mainspace"], ["@masp-ai/adapter", "adapter"]].map(([name, workspace]) => {
    const source = join(home, "releases", version, name!)
    mkdirSync(source, { recursive: true })
    cpSync(join(root, "packages", workspace!, "dist"), join(source, "dist"), { recursive: true })
    const pkg = JSON.parse(readFileSync(join(root, "packages", workspace!, "package.json"), "utf8")) as Record<string, unknown>
    writeFileSync(join(source, "package.json"), JSON.stringify({ ...pkg, version }))
    if (name === "@masp-ai/adapter") {
      const path = join(source, "dist/catalog.json")
      const catalog = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
      writeFileSync(path, JSON.stringify({ ...catalog, version, serverVersion: version }))
    }
    return { name: name!, version, source }
  })
}

// I38 starts from an already installed older pair; I36 owns first-install dependency resolution.
export function seedPreviousRuntime(home: string, releases: { name: string; version: string; source: string }[]): void {
  const prefix = join(home, ".masp/runtime/releases", releases[0]!.version)
  for (const release of releases) {
    // A managed release keeps the 0.12.5 folders whatever the published name: @masp-ai/server in @kfhfardin/masp, the adapter in @kfhfardin/masp-adapter.
    const destination = join(prefix, "node_modules", "@kfhfardin", release.name === "@masp-ai/server" ? "masp" : "masp-adapter")
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(release.source, destination, { recursive: true })
  }
  for (const name of ["better-sqlite3", "@opencode/plugin"]) {
    const target = join(prefix, "node_modules", name)
    mkdirSync(dirname(target), { recursive: true })
    symlinkSync(join(root, "node_modules", name), target, process.platform === "win32" ? "junction" : "dir")
  }
}

export function configureRegistry(home: string, env: NodeJS.ProcessEnv, url: string): void {
  writeFileSync(join(home, ".npmrc"), `registry=${url}\n@kfhfardin:registry=${url}\n@opencode:registry=${url}\nignore-scripts=true\naudit=false\nfund=false\n`)
  env.npm_config_registry = url
}

export function versionExecutable(home: string, name: string, version: string): { bin: string; versionFile: string } {
  mkdirSync(join(home, "bin"), { recursive: true })
  const versionFile = join(home, "bin", `${name}.version`)
  writeFileSync(versionFile, version)
  const script = join(home, "bin", `${name}-version.cjs`)
  writeFileSync(script, `if(process.argv[2]!=='--version')process.exit(2);console.log(require('node:fs').readFileSync(${JSON.stringify(versionFile)},'utf8'))`)
  const bin = join(home, "bin", name + (process.platform === "win32" ? ".cmd" : ""))
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"
  writeFileSync(bin, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`)
  chmodSync(bin, 0o755)
  return { bin, versionFile }
}

export function executionCopy(home: string): string {
  const directory = join(home, "execution-cache")
  mkdirSync(directory, { recursive: true })
  cpSync(join(root, "packages/adapter/dist"), join(directory, "dist"), { recursive: true })
  cpSync(join(root, "packages/adapter/package.json"), join(directory, "package.json"))
  return join(directory, "dist/cli.js")
}
export function runtime(home: string): string { return join(home, ".masp/runtime/releases", VERSION) }
export function installedCli(home: string): string { return join(runtime(home), "node_modules/@kfhfardin/masp-adapter/dist/cli.js") }
export function installedServer(home: string): string { return join(runtime(home), "node_modules/@kfhfardin/masp/dist/cli.js") }

// Domain/adapter suites use prepared artifacts; I36 owns registry resolution and bootstrap.
export function prepareHarnessRuntime(home: string): void {
  if (!existsSync(installedCli(home))) seedPreviousRuntime(home, versionedRelease(home, VERSION))
}
export function configureHarnessAdapter(home: string, server: string, platform: Platform, configFile: string): void {
  prepareHarnessRuntime(home)
  const data = join(home, ".masp"), prefix = runtime(home), launcher = installLauncher(data)
  const options = { data, server, plugin: join(prefix, "node_modules/@kfhfardin/masp-adapter/dist/adapters/opencode"), launcher, node: process.execPath, transport: "relay" as const }
  mkdirSync(dirname(configFile), { recursive: true })
  const text = existsSync(configFile) ? readFileSync(configFile, "utf8") : undefined
  writeFileSync(configFile, patchHostConfig(platform, text, options))
  if (platform === "claude-code") {
    const mcp = join(home, ".claude/.claude.json")
    writeFileSync(mcp, patchHostConfig(platform, existsSync(mcp) ? readFileSync(mcp, "utf8") : undefined, options, "mcp"))
    mkdirSync(join(data, platform), { recursive: true })
    writeFileSync(join(data, platform, "meta.json"), JSON.stringify({ server, hostVersion: "2.1.316" }))
  }
  saveState(data, { version: VERSION, server, runtime: prefix, node: process.execPath, local: true, managedAll: false, watch: false, transport: "relay", excluded: [], hosts: {}, updatedAt: Date.now() })
}

export function harnessCommand(home: string, env: NodeJS.ProcessEnv, args: string[]): CommandResult {
  prepareHarnessRuntime(home)
  const translated = args.filter(arg => !["--no-restart", "--no-open", "--wait"].includes(arg))
  const port = translated.indexOf("--port")
  if (port >= 0) translated.splice(port, 2, "--server", `http://127.0.0.1:${translated[port + 1]}`)
  if (translated[0] === "setup") translated.push("--no-watch", "--claude-transport", "relay")
  try {
    return { code: 0, out: execFileSync(process.execPath, [installedCli(home), ...translated], { env, cwd: home, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }), err: "" }
  } catch (error) {
    const result = error as { status?: number; stdout?: string; stderr?: string }
    return { code: result.status ?? 1, out: String(result.stdout ?? ""), err: String(result.stderr ?? "") }
  }
}

export async function cleanupHome(home: string, env: NodeJS.ProcessEnv): Promise<void> {
  const plist = join(home, "Library/LaunchAgents/dev.masp.adapters.plist")
  const unit = join(home, ".config/systemd/user/masp-adapters.service")
  if (process.platform === "darwin" && existsSync(plist)) execFileSync("launchctl", ["unload", plist], { env })
  if (process.platform === "linux" && existsSync(unit)) execFileSync("systemctl", ["--user", "disable", "--now", "masp-adapters.service"], { env })
  const watch = join(home, ".masp/install/watch.lock")
  if (existsSync(watch)) {
    const pid = Number(readFileSync(watch, "utf8"))
    if (pid > 0 && Number.isSafeInteger(pid)) try { process.kill(pid) } catch { /* Already stopped. */ }
  }
  const state = readState(join(home, ".masp"))
  const server = state?.local ? join(state.runtime, "node_modules/@kfhfardin/masp/dist/cli.js") : installedServer(home)
  if (existsSync(server)) {
    const result = await runNode(server, ["service", "uninstall"], env, home)
    if (result.code) throw new Error("Fixture service cleanup failed: " + result.out + result.err)
  }
  const pidfile = join(home, ".masp/masp.pid")
  if (existsSync(pidfile)) {
    const pid = Number(readFileSync(pidfile, "utf8"))
    if (pid > 0 && Number.isSafeInteger(pid)) {
      try { process.kill(pid) } catch { /* Already stopped. */ }
      await waitFor(async () => { try { process.kill(pid, 0); return false } catch { return true } }, 10_000, "fixture server to exit")
    }
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
}

export function relayState(home: string): string | undefined {
  const directory = join(home, ".masp/install/relays")
  if (!existsSync(directory)) return undefined
  const file = readdirSync(directory).filter(name => name.endsWith(".json")).at(-1)
  return file ? (JSON.parse(readFileSync(join(directory, file), "utf8")) as { state: string }).state : undefined
}
