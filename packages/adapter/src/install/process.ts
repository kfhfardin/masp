import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { delimiter, join } from "node:path"

export function findExecutable(name: string, explicit?: string): string | undefined {
  if (explicit && existsSync(explicit)) return explicit
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ""] : [""]
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) { const file = join(dir, name + suffix); if (existsSync(file)) return file }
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
