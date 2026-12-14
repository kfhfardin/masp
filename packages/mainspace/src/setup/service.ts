import { DATA_FILES } from "@masp/shared"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cliPath, dataDir, home } from "./paths.js"
import { isServeCommandLine, unsafeWindowsArg, windowsPowerShell } from "./safe.js"

export type ServiceStatus = "running" | "installed" | "not installed"

const TASK_NAME = "MASP MainSpace"
const LAUNCHD_LABEL = "dev.masp.mainspace"
const SYSTEMD_UNIT = "masp.service"
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const unitValue = (s: string) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\n/g, "\\n").replace(/\r/g, "\\r") + '"'
const unitArg = (s: string) => unitValue(s.replace(/\$/g, "$$$$"))

export interface ServiceOptions {
  port: number
  env?: NodeJS.ProcessEnv
}

// Installs MainSpace as a per-user login service and starts it. No elevation anywhere.
export function installService(opts: ServiceOptions): { ok: boolean; detail: string } {
  const env = opts.env ?? process.env
  const node = process.execPath
  const cli = cliPath()
  const data = dataDir(env)
  mkdirSync(data, { recursive: true })
  const log = join(data, "masp.log")

  try {
    if (process.platform === "win32") {
      // The per-user Startup folder: runs at logon, no elevation (a Scheduled Task logon trigger needs admin).
      // serve.cmd carries the environment; start.vbs launches it with no window.
      const launcher = join(data, "serve.cmd")
      if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) throw new Error("Invalid port")
      if ([node, cli, data, log, launcher].some(unsafeWindowsArg)) throw new Error("A path contains characters that are unsafe in a Windows startup script (quote, %, &, |, <, >, ^ or a line break)")
      writeFileSync(launcher, `@echo off\r\nset MASP_PORT=${opts.port}\r\nset MASP_DATA_DIR=${data}\r\n"${node}" "${cli}" serve >> "${log}" 2>&1\r\n`)
      const vbs = join(data, "start.vbs")
      writeFileSync(vbs, `CreateObject("WScript.Shell").Run """${launcher}""", 0, False\r\n`)
      const startup = windowsStartupFile(env)
      mkdirSync(join(startup, ".."), { recursive: true })
      writeFileSync(startup, `CreateObject("WScript.Shell").Run """${launcher}""", 0, False\r\n`)
      if (!pidAlive(data)) run("wscript.exe", [vbs])
      return { ok: true, detail: `Startup entry ${startup}; log: ${log}` }
    }
    if (process.platform === "darwin") {
      const dir = join(home(env), "Library", "LaunchAgents")
      mkdirSync(dir, { recursive: true })
      const plist = join(dir, `${LAUNCHD_LABEL}.plist`)
      writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(cli)}</string><string>serve</string></array>
  <key>EnvironmentVariables</key><dict><key>MASP_PORT</key><string>${opts.port}</string><key>MASP_DATA_DIR</key><string>${xml(data)}</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`)
      try { run("launchctl", ["unload", plist]) } catch { /* not loaded yet */ }
      run("launchctl", ["load", "-w", plist])
      return { ok: true, detail: `launchd agent ${LAUNCHD_LABEL}; log: ${log}` }
    }
    // Linux: a systemd user unit.
    const dir = join(env.XDG_CONFIG_HOME ?? join(home(env), ".config"), "systemd", "user")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, SYSTEMD_UNIT), `[Unit]
Description=MASP MainSpace
After=network.target

[Service]
ExecStart=${unitArg(node)} ${unitArg(cli)} serve
Environment=MASP_PORT=${opts.port}
Environment=${unitValue("MASP_DATA_DIR=" + data)}
Restart=on-failure

[Install]
WantedBy=default.target
`)
    run("systemctl", ["--user", "daemon-reload"])
    run("systemctl", ["--user", "enable", "--now", join(dir, SYSTEMD_UNIT)])
    return { ok: true, detail: `systemd user unit ${SYSTEMD_UNIT}; logs: journalctl --user -u masp` }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) }
  }
}

export function uninstallService(env: NodeJS.ProcessEnv = process.env): { ok: boolean; detail: string } {
  try {
    if (process.platform === "win32") {
      const startup = windowsStartupFile(env)
      if (existsSync(startup)) unlinkSync(startup)
      const pid = readPid(dataDir(env))
      let stopped = false
      // A stale masp.pid may name an unrelated process now: only a verified MainSpace server is stopped.
      if (pid && pidAlive(dataDir(env))) {
        if (isServeCommandLine(windowsCommandLine(pid) ?? "")) { run("taskkill", ["/PID", String(pid), "/T", "/F"]); stopped = true }
        else try { unlinkSync(join(dataDir(env), DATA_FILES.pid)) } catch { /* already gone */ }
      }
      return { ok: true, detail: `Startup entry removed${stopped ? `; stopped MainSpace (pid ${pid})` : pid ? `; pid ${pid} is not a MainSpace server, left running` : ""}` }
    }
    if (process.platform === "darwin") {
      const plist = join(home(env), "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`)
      if (existsSync(plist)) { run("launchctl", ["unload", "-w", plist]); unlinkSync(plist) }
      return { ok: true, detail: `launchd agent ${LAUNCHD_LABEL} removed` }
    }
    const unit = join(env.XDG_CONFIG_HOME ?? join(home(env), ".config"), "systemd", "user", SYSTEMD_UNIT)
    if (existsSync(unit)) { run("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]); unlinkSync(unit); run("systemctl", ["--user", "daemon-reload"]) }
    return { ok: true, detail: `systemd user unit ${SYSTEMD_UNIT} removed` }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) }
  }
}

export function serviceStatus(env: NodeJS.ProcessEnv = process.env): ServiceStatus {
  try {
    if (process.platform === "win32") {
      if (!existsSync(windowsStartupFile(env))) return "not installed"
      return pidAlive(dataDir(env)) ? "running" : "installed"
    }
    if (process.platform === "darwin") {
      const out = run("launchctl", ["list"])
      return new RegExp(`\\b${LAUNCHD_LABEL}\\b`).test(out) ? "running" : "not installed"
    }
    const out = run("systemctl", ["--user", "is-active", SYSTEMD_UNIT])
    return out.trim() === "active" ? "running" : "installed"
  } catch {
    return "not installed"
  }
}

// Starts a detached foreground-less server for the current session only (used when the service install fails).
export function startDetached(port: number, env: NodeJS.ProcessEnv = process.env): void {
  const child = spawn(process.execPath, [cliPath(), "serve"], {
    env: { ...env, MASP_PORT: String(port) },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  child.unref()
}

// The command line of a running process, or undefined when it cannot be read. Only the system's own PowerShell may
// answer: an unreadable command line means no kill, never a PATH lookup.
function windowsCommandLine(pid: number): string | undefined {
  const powershell = windowsPowerShell()
  if (!powershell) return undefined
  try { return run(powershell, ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]).trim() || undefined } catch { return undefined }
}

function windowsStartupFile(env: NodeJS.ProcessEnv): string {
  const appdata = env.APPDATA ?? join(home(env), "AppData", "Roaming")
  return join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${TASK_NAME}.vbs`)
}

// masp serve writes <data>/masp.pid while it runs (cli.ts); these read it.
export function readPid(data: string): number | undefined {
  try {
    const n = Number(readFileSync(join(data, DATA_FILES.pid), "utf8").trim())
    return Number.isInteger(n) && n > 0 ? n : undefined
  } catch {
    return undefined
  }
}

export function pidAlive(data: string): boolean {
  const pid = readPid(data)
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function run(cmd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): string {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...extraEnv },
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  })
}
