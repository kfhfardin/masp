import { readdirSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { UsageCursors, reportFile, type AdapterStore, type UsageClient } from "@masp/adapter-core"
import { transcriptID, usageFromTranscript } from "./transcript.js"
import type { HookInput, SubagentInput } from "./types.js"

// LLD 11 §6: reading the token counts in a session's transcript and reporting them. Runs only after the hook's answer has been
// printed, prints nothing, and never writes the Agent record (whose marks keep the context block from being given twice).
// Not core: real I/O over adapter-core's reader; the parser is `usageFromTranscript`.

export const METERED_EVENTS = new Set(["Stop", "SubagentStop", "SessionEnd"])
const PASS_LIMIT_MS = 3_000

const within = <T>(ms: number, work: Promise<T>): Promise<T | undefined> =>
  Promise.race([work, new Promise<undefined>(resolve => { const t = setTimeout(() => resolve(undefined), ms); t.unref?.() })])

// After a turn (Stop), a subagent's run (SubagentStop) or the session's end: one pass over that Agent's own transcript.
export async function meterEvent(input: HookInput, store: AdapterStore, client: UsageClient, dataDir: string): Promise<void> {
  if (!METERED_EVENTS.has(input.hook_event_name)) return
  const sub = input.hook_event_name === "SubagentStop" ? input as SubagentInput : undefined
  const key = sub ? sub.agent_id : input.session_id
  const path = sub ? sub.agent_transcript_path ?? (input.transcript_path ? join(dirname(input.transcript_path), input.session_id, "subagents", `agent-${sub.agent_id}.jsonl`) : undefined) : input.transcript_path
  if (!key || !path) return
  const rec = await store.getAgent(key)
  if (!rec) return
  await within(PASS_LIMIT_MS, reportFile(client, new UsageCursors(join(dataDir, "usage")), key, rec.agentID, path, usageFromTranscript, { final: true }))
}

// The watcher's pass during long turns (LLD 11 §6.2): every transcript changed in the last 10 minutes whose session or
// subagent is registered. Not final: the last request of a file still being written is left for the next pass.
export async function sweepUsage(claudeDir: string, store: AdapterStore, client: UsageClient, dataDir: string, budgetMs = 20_000): Promise<number> {
  const deadline = Date.now() + budgetMs, since = Date.now() - 10 * 60_000
  const cursors = new UsageCursors(join(dataDir, "usage"))
  let reported = 0
  const files: string[] = []
  const list = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }) } catch { return [] } }
  for (const project of list(join(claudeDir, "projects"))) {
    if (!project.isDirectory()) continue
    const base = join(claudeDir, "projects", project.name)
    for (const entry of list(base)) {
      if (entry.isFile()) files.push(join(base, entry.name))
      else if (entry.isDirectory()) for (const sub of list(join(base, entry.name, "subagents"))) if (sub.isFile()) files.push(join(base, entry.name, "subagents", sub.name))
    }
  }
  for (const file of files) {
    if (Date.now() > deadline) break
    const id = transcriptID(file.split(/[\\/]/).pop()!)
    if (!id) continue
    try { if (statSync(file).mtimeMs < since) continue } catch { continue }
    const rec = await store.getAgent(id)
    if (!rec) continue
    reported += (await within(PASS_LIMIT_MS, reportFile(client, cursors, id, rec.agentID, file, usageFromTranscript, { final: false }))) ?? 0
  }
  return reported
}
