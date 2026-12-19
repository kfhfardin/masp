import { existsSync } from "node:fs"
import { join } from "node:path"
import { home } from "../install/state.js"
import { claudeConfigDir } from "@masp/adapter-core"
import { findExecutable, run } from "../install/process.js"
import { edit, parseConfig, type HostConfigOptions } from "./config.js"
import type { HostEvidence } from "../install/policy.js"

export const claudeDirectory = () => claudeConfigDir()
export const claudeSettings = () => join(claudeDirectory(), "settings.json")
export const claudeMcp = () => process.env.CLAUDE_CONFIG_DIR ? join(claudeDirectory(), ".claude.json") : join(home(), ".claude.json")
// LLD 13 §7.2: PreCompact is sync, because its stdout becomes the summary's instructions.
// LLD 16 §7.3: PostToolUse runs in the background and prints nothing: it only tells MainSpace the step for the thread's trail.
// LLD 16 §19: it is also marked asyncRewake, like the waiting hook at Stop: when the thread is owed a hand-in, the hook exits
// with code 2 and the text, and Claude Code shows it to the model in its running turn. No tool call waits for the hook.
const events = ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd", "PreToolUse", "PostToolUse", "PreCompact"]
const sync = new Set(["SessionStart", "UserPromptSubmit", "Stop", "PreToolUse", "PreCompact"])
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
const normalize = (value: string) => process.platform === "win32" ? value.replace(/\\/g, "/").toLowerCase() : value
export function patchClaude(text: string, options: HostConfigOptions, kind: "settings" | "mcp"): string {
  const doc = parseConfig(text)
  if (kind === "mcp") {
    const old = record(record(doc.mcpServers).masp)
    const oldUrl = typeof old.url === "string" ? old.url.replace(/\/+$/, "") : ""
    const args = Array.isArray(old.args) ? old.args : []
    if (Object.keys(old).length && oldUrl !== options.server + "/mcp" && !args.includes(options.launcher)) throw new Error("Existing masp MCP entry points elsewhere; resolve the conflict explicitly")
    if (options.remove) return edit(text, ["mcpServers", "masp"], undefined)
    const entry = options.transport === "http" ? { type: "http", url: options.server + "/mcp" } : { type: "stdio", command: options.node, args: [options.launcher, "relay"], env: { MASP_DATA_DIR: options.data, MASP_SERVER: options.server } }
    return edit(text, ["mcpServers", "masp"], entry)
  }
  if (doc.hooks !== undefined && (typeof doc.hooks !== "object" || Array.isArray(doc.hooks) || !doc.hooks)) throw new Error("Invalid Claude hooks configuration")
  let out = text
  const legacy = normalize(join(options.data, "claude-code", "hook.js"))
  for (const event of events) {
    const current = record(parseConfig(out).hooks)[event]
    if (current !== undefined && !Array.isArray(current)) throw new Error("Invalid Claude hook group")
    const groups = (current ?? []) as unknown[]
    const cleaned = groups.flatMap(group => {
      const g = record(group)
      if (!Array.isArray(g.hooks)) throw new Error("Invalid Claude hook handlers")
      const hooks = g.hooks.filter(raw => {
        const h = record(raw)
        const args = Array.isArray(h.args) ? h.args : []
        const path = normalize(String(args[0] ?? h.command ?? ""))
        return path !== legacy && path !== normalize(options.launcher)
      })
      return hooks.length ? [{ ...g, hooks }] : []
    })
    if (!options.remove) cleaned.push({ hooks: [{ type: "command", command: options.node, args: [options.launcher, "hook"], timeout: 20, ...(sync.has(event) ? {} : { async: true, ...(event === "PostToolUse" ? { asyncRewake: true } : {}) }) }] })
    // LLD 14 §13.3 (spike S5): the background Stop hook that wakes an idle session for its continuous rooms' messages. Under
    // standing permission only; it exits at once for a session in no continuous room.
    if (!options.remove && event === "Stop" && options.permissions !== "ask") cleaned.push({ hooks: [{ type: "command", command: options.node, args: [options.launcher, "hook", "--rewake"], timeout: 600, async: true, asyncRewake: true }] })
    out = edit(out, ["hooks", event], cleaned.length ? cleaned : undefined)
  }
  return out
}
export async function detectClaude(): Promise<HostEvidence> {
  const bin = findExecutable("claude", process.env.CLAUDE_BIN) ?? findExecutable("claude", join(home(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"))
  let version: string | undefined
  if (bin) try { version = /\d+\.\d+\.\d+/.exec(run(bin, ["--version"]))?.[0] } catch { /* Report unknown compatibility. */ }
  return { detected: Boolean(bin) || existsSync(claudeDirectory()), active: false, ...(version ? { version } : {}) }
}
