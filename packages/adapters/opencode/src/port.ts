import { isAbsolute, relative, resolve } from "node:path"

// LLD 16 §7.11: what a Port session may do in OpenCode. The MASP tools, and reading inside the thread's own directory:
// never a file elsewhere (another project, MASP's own keys, a login), never a `.env` file, never the network, never an edit
// or a command. Every path the action names must pass. Pure.
const READS = new Set(["read", "grep", "glob", "list", "ls", "codesearch", "search", "todoread", "todowrite"])
export function portAllows(action: string, resources: readonly string[], directory: string): boolean {
  const name = action.toLowerCase()
  if (name === "masp" || name.startsWith("masp_") || name.startsWith("masp.")) return true
  if (!READS.has(name)) return false
  return resources.every((r) => {
    if (r === "*" || r === "") return true
    const path = resolve(directory, r.replace(/[*?].*$/, "") || ".")
    const rel = relative(directory, path)
    if (rel.startsWith("..") || isAbsolute(rel)) return false
    return !rel.split(/[\\/]/).some((part) => /^\.env(\..*)?$/i.test(part))
  })
}
