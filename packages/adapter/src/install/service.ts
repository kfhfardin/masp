import { DATA_FILES } from "@masp/shared"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { atomicWrite } from "./state.js"
import { findExecutable, run, launch, windowsPowerShell } from "./process.js"

// Process identification is trusted before a kill: only the system's own PowerShell may answer, or nothing does.
const powershell = (): string => { const file = windowsPowerShell(); if (!file) throw new Error("Windows PowerShell not found under the system root"); return file }

export interface Health { version: string; db: string }
export async function health(origin: string): Promise<Health | undefined> {
  try {
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(2000), redirect: "error" })
    const body = await response.json() as Partial<Health> & { ok?: boolean }
    if (response.ok && body.ok && body.db === "ok" && typeof body.version === "string" && response.headers.get("X-MASP-Version") === body.version) return { version: body.version, db: body.db }
  } catch { /* Absence is handled by the installation plan. */ }
  return undefined
}
export async function waitHealthy(origin: string, version: string): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if ((await health(origin))?.version === version) return
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error("MainSpace failed its version/health check; keep the backup and inspect masp.log")
}
export function runningCommand(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid service PID")
  if (process.platform === "win32") return run(powershell(), ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`])
  return run("ps", ["-ww", "-p", String(pid), "-o", "args="])
}
export function identifyServer(data: string, origin: string): { pid: number; cli: string } {
  const pid = Number(readFileSync(join(data, DATA_FILES.pid), "utf8").trim())
  const line = runningCommand(pid)
  const match = /(?:"([^"]*[\\/]@kfhfardin[\\/]masp[\\/]dist[\\/]cli\.js)"|([^\s"]*[\\/]@kfhfardin[\\/]masp[\\/]dist[\\/]cli\.js))\s+serve\b/.exec(line)
  let cli = match?.[1] ?? match?.[2]
  if (process.platform === "linux") {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean)
    cli = args.length === 3 && args[2] === "serve" ? args[1] : undefined
  } else if (process.platform === "darwin") {
    // ps does not retain argv boundaries. Match complete known runtime paths,
    // including spaces, instead of treating a path suffix as the executable.
    const releases = join(data, "runtime", "releases")
    const paths = existsSync(releases) ? readdirSync(releases).map(version => join(releases, version, "node_modules/@kfhfardin/masp/dist/cli.js")).filter(existsSync) : []
    const candidates = paths.flatMap(path => [path, realpathSync.native(path)])
    const nodes = [process.execPath, realpathSync.native(process.execPath)]
    cli = candidates.find(candidate => nodes.some(node => line.trim() === `${node} ${candidate} serve`))
  }
  if (cli && !/[\\/]@kfhfardin[\\/]masp[\\/]dist[\\/]cli\.js$/.test(cli)) cli = undefined
  if (!cli || !existsSync(cli)) throw new Error("Cannot identify the installed MainSpace process; stop the intended server explicitly before continuing")
  const url = new URL(origin)
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  let owners: number[]
  if (process.platform === "win32") {
    // The endpoint health check establishes a serving socket; bind its port to the PID
    // without relying on a provider-specific State enum (some CIM providers omit it).
    const output = run(powershell(), ["-NoProfile", "-Command", `(Get-NetTCPConnection -LocalPort ${port} -ErrorAction Stop).OwningProcess`])
    owners = output.split(/\s+/).map(Number)
  } else if (process.platform === "darwin") {
    owners = run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).split(/\s+/).map(Number)
  } else {
    const output = run("ss", ["-ltnp", `sport = :${port}`])
    owners = [...output.matchAll(/pid=(\d+)/g)].map(m => Number(m[1]))
  }
  if (!owners.includes(pid)) throw new Error("The recorded MainSpace PID does not own the requested port; no process stopped")
  return { pid, cli }
}
export async function stopServer(data: string, origin: string): Promise<void> {
  const current = identifyServer(data, origin)
  run(process.execPath, [current.cli, "service", "uninstall"], { ...process.env, MASP_DATA_DIR: data })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try { process.kill(current.pid, 0) } catch { return }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error("MainSpace has not exited; no backup or replacement started")
}
export function backupState(data: string, hostFiles: string[], cli: string, previousCli?: string): string {
  const backup = join(dirname(data), `${basename(data)}-backups`, `before-upgrade-${Date.now()}`)
  if (resolve(backup).startsWith(resolve(data) + "/") || resolve(backup).startsWith(resolve(data) + "\\")) throw new Error("Backup must be outside live data")
  mkdirSync(backup, { recursive: true, mode: 0o700 })
  // The runtime folder holds installed releases, which the registry can reinstall; the previous server is kept below as a
  // package. Copying it made every backup grow by a release (1.5 GB after a dozen upgrades) for no recovery value.
  const runtime = resolve(data, "runtime").toLowerCase()
  if (existsSync(data)) cpSync(data, join(backup, "data"), { recursive: true, preserveTimestamps: true, filter: source => resolve(source).toLowerCase() !== runtime })
  mkdirSync(join(backup, "host-config"))
  const files: Record<string, string> = {}
  for (const [index, file] of hostFiles.entries()) if (existsSync(file)) {
    const target = join(backup, "host-config", `${index}-${basename(file)}`)
    cpSync(file, target)
    files[file] = target
  }
  const db = join(backup, "data", DATA_FILES.db)
  const verification = existsSync(db) ? JSON.parse(run(process.execPath, [cli, "verify-state", db], process.env, 120_000)) as unknown : null
  // An operator-supplied MASP_SECRET_KEY stays with the operator: the backup records only that one is in use.
  if (previousCli) {
    const npm = findExecutable("npm")
    if (!npm) throw new Error("npm is required to preserve the previous server artifact")
    const artifacts = join(backup, "artifacts")
    mkdirSync(artifacts)
    run(npm, ["pack", dirname(dirname(previousCli)), "--ignore-scripts", "--pack-destination", artifacts], process.env, 60_000)
  }
  atomicWrite(join(backup, "manifest.json"), JSON.stringify({ createdAt: Date.now(), data, files, verification, externalSecretKey: Boolean(process.env.MASP_SECRET_KEY) }, null, 2))
  return backup
}

export function backupConfig(data: string, files: { file: string; before: string | undefined }[]): string {
  const backup = join(dirname(data), `${basename(data)}-backups`, `config-${Date.now()}-${process.pid}`)
  const paths: Record<string, string> = {}
  for (const [index, entry] of files.entries()) if (entry.before !== undefined) {
    const file = join(backup, `${index}-${basename(entry.file)}`)
    atomicWrite(file, entry.before)
    paths[entry.file] = file
  }
  atomicWrite(join(backup, "manifest.json"), JSON.stringify({ createdAt: Date.now(), files: paths }, null, 2))
  return backup
}

export function startServer(data: string, cli: string, port: number): void {
  run(process.execPath, [cli, "service", "install", "--port", String(port)], { ...process.env, MASP_DATA_DIR: data, MASP_PORT: String(port) }, 60_000)
}

export function installWatcher(data: string, launcher: string): void {
  const node = process.execPath
  const environment = Object.fromEntries(["HOME", "PATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CODEX_SQLITE_HOME"].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]))
  if (process.platform === "win32") {
    if (!process.env.APPDATA) throw new Error("APPDATA is required to install the per-user watcher")
    const startup = join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "MASP Adapters.vbs")
    const escaped = `"${node}" "${launcher}" watch`.replace(/"/g, '""')
    atomicWrite(startup, `CreateObject("WScript.Shell").Run "${escaped}", 0, False\r\n`)
  } else if (process.platform === "darwin") {
    const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    const home = process.env.HOME!
    const file = join(home, "Library", "LaunchAgents", "dev.masp.adapters.plist")
    const variables = Object.entries(environment).map(([key, value]) => `<key>${key}</key><string>${escape(value)}</string>`).join("")
    atomicWrite(file, `<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>dev.masp.adapters</string><key>ProgramArguments</key><array><string>${escape(node)}</string><string>${escape(launcher)}</string><string>watch</string></array><key>EnvironmentVariables</key><dict>${variables}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict></dict></plist>`)
    try { run("launchctl", ["unload", file]) } catch { /* New service. */ }
    run("launchctl", ["load", file])
  } else {
    const config = process.env.XDG_CONFIG_HOME ?? join(process.env.HOME!, ".config")
    const escape = (s: string) => '"' + s.replace(/%/g, "%%").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r") + '"'
    const argument = (s: string) => escape(s.replace(/\$/g, "$$$$"))
    const variables = Object.entries(environment).map(([key, value]) => `Environment=${escape(key + "=" + value)}\n`).join("")
    const file = join(config, "systemd", "user", "masp-adapters.service")
    atomicWrite(file, `[Unit]\nDescription=MASP adapter reconciliation\n[Service]\nExecStart=${argument(node)} ${argument(launcher)} watch\n${variables}Restart=on-failure\n[Install]\nWantedBy=default.target\n`)
    run("systemctl", ["--user", "daemon-reload"])
    run("systemctl", ["--user", "enable", "--now", file])
  }
  if (process.platform === "win32") launch(node, [launcher, "watch"], { ...process.env, MASP_DATA_DIR: data })
}
