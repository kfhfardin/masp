import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join, posix, win32 } from "node:path"

// Windows PowerShell by its absolute path under the system root, never by a bare name that PATH or the current directory
// would resolve: whatever is found there runs with the user's session. Undefined when the system root is unset or the
// file is absent; callers decide between failing and skipping, never falling back to PATH.
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | undefined {
  const root = env.SystemRoot ?? env.windir
  if (!root) return undefined
  const file = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  return exists(file) ? file : undefined
}

// The first file on PATH this platform can start by name. On Windows that is one with an extension Windows runs, as
// cmd.exe and PowerShell resolve it: an extensionless file there (a POSIX shell script, say) cannot be spawned, so the
// lookup goes on to the next directory instead of returning a file that fails when it is run.
export function findExecutable(name: string, explicit?: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): string | undefined {
  if (explicit && exists(explicit)) return explicit
  const windows = platform === "win32", path = windows ? win32 : posix
  const suffixes = windows ? [".exe", ".cmd", ".bat"] : [""]
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    for (const suffix of suffixes) { const file = path.join(dir, name + suffix); if (exists(file)) return file }
  }
  return undefined
}
export function command(file: string, args: string[]): { file: string; args: string[]; verbatim?: boolean } {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(file)) return { file, args }
  if ([file, ...args].some(v => /["%\r\n&|<>^]/.test(v))) throw new Error("Unsafe Windows command argument")
  return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${[file, ...args].map(v => `"${v}"`).join(" ")}"`], verbatim: true }
}
export function run(file: string, args: string[], env = process.env, timeout = 30_000): string {
  const cmd = command(file, args)
  const result = spawnSync(cmd.file, cmd.args, { env, encoding: "utf8", timeout, windowsHide: true, windowsVerbatimArguments: cmd.verbatim ?? false, stdio: ["ignore", "pipe", "pipe"] })
  if (result.error || result.status !== 0) throw new Error(`Command failed: ${file} (${args[0] ?? ""}); inspect the relevant service log`)
  return result.stdout.trim()
}
export function launch(file: string, args: string[], env = process.env): void {
  const cmd = command(file, args)
  const child = spawn(cmd.file, cmd.args, { env, detached: true, windowsHide: true, windowsVerbatimArguments: cmd.verbatim ?? false, stdio: "ignore" })
  child.on("error", () => console.error("[masp] Detached process could not start; inspect adapter/service status"))
  child.unref()
}
