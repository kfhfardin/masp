import { callerThread, hostID } from "./identity.js"
import { clientFor, enrollment, threadStore } from "./state.js"
import { metadata } from "./discovery.js"
import { CodexEnrollment } from "@masp/adapter-core"
import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export async function bindCall(meta: unknown, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = callerThread(meta)
  const store = enrollment()
  const record = await threadStore(store, id).getAgent(hostID(store.id, id))
  if (!record) throw new Error("CODEX_THREAD_UNKNOWN")
  const token = await clientFor(store).sessionToken(record.agentID)
  if (!token) throw new Error("AUTH_REQUIRED")
  const { agent_id: _id, agent_token: _token, ...args } = input
  return { ...args, agent_id: record.agentID, agent_token: token }
}

export async function inspectStore(value: unknown): Promise<Record<string, unknown>> {
  const store = CodexEnrollment.parse(value)
  try {
    return await metadata(store, async call => {
      const result = await call("hooks/list", { cwds: [store.home] }) as { data: { hooks: { command?: string; enabled: boolean; trustStatus: string; eventName?: string }[]; errors: unknown[] }[] }
      const all = result.data.flatMap(entry => entry.hooks).filter(h => h.command?.includes("codex-hook"))
      // LLD 16 §19: the hook inside a turn is wanted, not required: without it a hand-in waits for the turn's end.
      // LLD 17 §10: the hook before a tool call is wanted too: without it the check runs right after each call.
      const hooks = all.filter(h => h.eventName !== "postToolUse" && h.eventName !== "preToolUse"), inTurn = all.filter(h => h.eventName === "postToolUse"), before = all.filter(h => h.eventName === "preToolUse")
      return { store: store.id, lifecycle: hooks.length >= 7 && hooks.every(h => h.enabled && h.trustStatus === "trusted") ? "trusted" : "awaiting_hook_trust", midturn: inTurn.length > 0 && inTurn.every(h => h.enabled && h.trustStatus === "trusted") ? "trusted" : "awaiting_hook_trust", check: before.length > 0 && before.every(h => h.enabled && h.trustStatus === "trusted") ? "trusted" : "awaiting_hook_trust", nativeAcceptance: "requires_human_verification" }
    })
  } catch { return { store: store.id, lifecycle: "metadata_unavailable", nativeAcceptance: "requires_human_verification" } }
}

// LLD 16 §19.7 (D7, owner 2026-12-18): what a host makes its user approve before it runs MASP's commands is asked once, with
// every such command shown together. On Codex that is the trust of MASP's hooks. `hooksAwaiting` is the group: each MASP
// hook Codex will not run yet, with its exact command. `approveHooks` records the user's yes the way Codex records it (the
// hook's hash under `hooks.state` in config.toml) and reads it back. It is only ever called with the user's answer, and it
// touches MASP's own entries only: an entry whose command is not this store's `codex-hook` launcher is never named.
export interface HookAwaiting { event: string; command: string; key: string; hash: string; status: string }
type Listed = { key?: string; command?: string; eventName?: string; enabled?: boolean; trustStatus?: string; currentHash?: string }
async function maspHooks(store: CodexEnrollment): Promise<Listed[]> {
  return await metadata(store, async call => {
    const result = await call("hooks/list", { cwds: [store.home] }) as { data: { hooks: Listed[] }[] }
    return result.data.flatMap(entry => entry.hooks).filter(h => h.command?.includes("codex-hook") && h.command.includes(store.id))
  })
}
const awaiting = (hooks: Listed[]): HookAwaiting[] => hooks.filter(h => h.trustStatus !== "trusted" && h.trustStatus !== "managed" && h.key && h.currentHash)
  .map(h => ({ event: h.eventName ?? "", command: h.command ?? "", key: h.key!, hash: h.currentHash!, status: h.trustStatus ?? "untrusted" }))
export async function hooksAwaiting(value: unknown): Promise<HookAwaiting[]> {
  return awaiting(await maspHooks(CodexEnrollment.parse(value)))
}
// The `[hooks.state.'<key>']` table of one hook, as Codex writes it. A key that cannot stand in a TOML literal string is not written.
const stateHeader = (key: string) => "[hooks.state.'" + key + "']"
// config.toml with the approval of these hooks recorded: an earlier table of the same hook (a changed command) is replaced. Pure.
export function withHookApprovals(text: string, hooks: readonly { key: string; hash: string }[]): string {
  const NL = String.fromCharCode(10)
  let out = text
  for (const hook of hooks) {
    if (hook.key.includes("'") || /[\r\n]/.test(hook.key) || !/^sha256:[0-9a-f]{64}$/.test(hook.hash)) continue
    const header = stateHeader(hook.key)
    let inside = false
    out = out.split(NL).filter(line => {
      const t = line.trim()
      if (t === header) { inside = true; return false }
      if (inside && (t.startsWith("[") || t === "")) inside = false
      return !inside
    }).join(NL)
    out = out.replace(/\s*$/, "") + NL + NL + header + NL + 'trusted_hash = "' + hook.hash + '"' + NL
  }
  return out
}
export async function approveHooks(value: unknown): Promise<{ approved: HookAwaiting[]; still: HookAwaiting[]; backup?: string }> {
  const store = CodexEnrollment.parse(value)
  const group = awaiting(await maspHooks(store))
  if (group.length === 0) return { approved: [], still: [] }
  const file = join(store.home, "config.toml")
  const text = readFileSync(file, "utf8")
  const next = withHookApprovals(text, group)
  if (next === text) return { approved: [], still: group }
  const backup = file + ".before-masp-approval-" + Date.now()
  copyFileSync(file, backup)
  const tmp = file + ".masp-" + process.pid
  writeFileSync(tmp, next, { mode: 0o600 })
  renameSync(tmp, file)
  // Read back: only what Codex itself now reports as trusted counts as approved.
  const still = awaiting(await maspHooks(store))
  return { approved: group.filter(g => !still.some(s => s.key === g.key)), still, backup }
}
