import { existsSync } from "node:fs"
import { join } from "node:path"

// Windows hands arguments to cmd.exe, batch files and VBScript as text, so a value that carries a quote, percent,
// line break or command metacharacter can change what runs. These checks are the only gate before such text is built.
const UNSAFE_WINDOWS = /["%\r\n&|<>^]/

// True when a value must never reach a Windows shell, batch file or script.
export const unsafeWindowsArg = (value: string): boolean => UNSAFE_WINDOWS.test(value)

// True when a process command line is a MainSpace server (`.../dist/cli.js serve`, checkout or installed package).
export const isServeCommandLine = (commandLine: string): boolean =>
  /[\\/]dist[\\/]cli\.js"?\s+serve(\s|$)/i.test(commandLine) && /masp|mainspace/i.test(commandLine)

// http(s) with no credentials or shell metacharacters: the only kind of URL handed to the Windows `start` command.
export const safeBrowserUrl = (url: string): boolean => {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) && !u.username && !u.password && !unsafeWindowsArg(url) && !/\s/.test(url) } catch { return false }
}

// Windows PowerShell by its absolute path under the system root, never by a bare name that PATH or the current directory
// would resolve. Undefined when the system root is unset or the file is absent; never a PATH fallback.
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | undefined {
  const root = env.SystemRoot ?? env.windir
  if (!root) return undefined
  const file = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  return exists(file) ? file : undefined
}

export function assertSafeWindowsCommand(bin: string, args: string[]): void {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin) && [bin, ...args].some(unsafeWindowsArg)) throw new Error("Unsafe Windows command argument")
}
