import type { ToolCall } from "@masp/adapter-core"

// LLD 17 §10 on OpenCode. The host asks its permission step before every tool call, with the action and what it acts
// on (measured on OpenCode 2.2, 2026-12-24): a `shell` call names its command line, and `write` and `edit` are the
// action `edit` with the file's path. That step is where the check runs. A refusal reaches the model as "Permission
// denied" with no reason, so what the check hands over is steered into the running turn as its own message.

// The tool call an OpenCode permission step is about, for the check. Nothing for MASP's own actions and for a step that
// names nothing to match. Pure.
export function openCodeCall(action: string, resources: readonly string[]): ToolCall | undefined {
  const name = action.toLowerCase()
  if (!name || name === "masp" || name.startsWith("masp.") || name.startsWith("masp_")) return undefined
  const named = resources.filter((r) => r && r !== "*")
  if (name === "shell" || name === "bash") return named[0] ? { name: "shell", command: named[0], paths: [], write: false } : undefined
  if (name === "edit" || name === "write" || name === "patch") return { name: "edit", paths: [...named], write: true }
  // §7.8: OpenCode's skill tool asks for the skill by name; a read names the file.
  if (name === "skill") return named[0] ? { name, paths: [], write: false, skill: named[0] } : undefined
  if (name === "read") return named.length ? { name, paths: [], write: false, read: [...named] } : undefined
  return { name, paths: [], write: false }
}
