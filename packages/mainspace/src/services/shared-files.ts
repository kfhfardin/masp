import { stat } from "node:fs/promises"
import { spawn } from "node:child_process"
import { dirname, isAbsolute, win32 } from "node:path"

export interface SharedFileReference { label: string; path: string }

// Only explicit whole-line references are indexed; prose containing a path is not a file share.
export function fileReferences(text: string): SharedFileReference[] {
  const files: SharedFileReference[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:(.+?):\s+)?((?:[a-z]:[\\/]|\/(?!\/)).+)$/i)
    if (!match) continue
    const path = match[2]!.trim()
    if (/[\x00-\x1f\x7f]/.test(path) || path.startsWith("/dev/")) continue
    files.push({ label: match[1]?.trim() || path.split(/[\\/]/).at(-1) || "File", path })
  }
  return files
}

export class FileLocationError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code) }
}

interface RevealDeps {
  platform: NodeJS.Platform
  stat: (path: string) => Promise<{ isDirectory(): boolean }>
  launch: (command: string, args: string[]) => Promise<void>
}

const launch: RevealDeps["launch"] = (command, args) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { shell: false, detached: true, stdio: "ignore" })
  child.once("error", reject)
  child.once("spawn", () => { child.unref(); resolve() })
})

// Reveal the file in the MainSpace machine's file manager, without executing the shared file.
export async function revealFileLocation(path: string, deps: RevealDeps = { platform: process.platform, stat, launch }): Promise<void> {
  const absolute = deps.platform === "win32" ? /^[a-z]:[\\/]/i.test(path) && win32.isAbsolute(path) : isAbsolute(path)
  if (!absolute || /[\x00-\x1f\x7f]/.test(path) || path.startsWith("//") || path.startsWith("/dev/")) throw new FileLocationError("INVALID_FILE_PATH", 400)
  let directory: boolean
  try { directory = (await deps.stat(path)).isDirectory() }
  catch { throw new FileLocationError("FILE_NOT_AVAILABLE", 404) }
  try {
    if (deps.platform === "win32") await deps.launch("explorer.exe", [directory ? path : `/select,${path}`])
    else if (deps.platform === "darwin") await deps.launch("open", directory ? [path] : ["-R", path])
    else await deps.launch("xdg-open", [directory ? path : dirname(path)])
  } catch { throw new FileLocationError("FILE_MANAGER_UNAVAILABLE", 503) }
}
