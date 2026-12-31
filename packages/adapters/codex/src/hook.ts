import { CHECKPOINT_TEXT, PORT_SESSION_ENV } from "@masp/adapter-core"
import { CodexAdapter } from "./adapter.js"
import { enrollment } from "./state.js"
import { writeJson, dataDir } from "./state.js"
import { join } from "node:path"
import { meterEvent, sweepUsage } from "./usage.js"

async function main(): Promise<void> {
  // LLD 16 §7.2: a Port session is not a thread. It is not registered, gets no context and no dispatch, and reports nothing.
  if (process.env[PORT_SESSION_ENV]) { if (!process.argv.includes("--usage-sweep") && !process.argv.includes("--backfill")) process.stdout.write("{}\n"); return }
  const store = enrollment(), adapter = new CodexAdapter(store)
  // LLD 11 §6.2: the watcher's pass over rollouts written during long turns. No hook event, nothing printed.
  if (process.argv.includes("--usage-sweep")) { await sweepUsage(store); return }
  if (process.argv.includes("--backfill")) {
    await adapter.drain()
    const path = join(dataDir(), "codex/stores", store.id + ".backfill.json")
    try { await adapter.backfill(); writeJson(path, { at: Date.now(), status: "complete" }) }
    catch { writeJson(path, { at: Date.now(), status: "history_deferred" }); throw new Error("HISTORY_DEFERRED") }
    return
  }
  let text = ""
  for await (const chunk of process.stdin) { text += String(chunk); if (text.length > 2_000_000) throw new Error("HOOK_TOO_LARGE") }
  const input = JSON.parse(text) as { hook_event_name: string; session_id: string; agent_id?: string }
  // LLD 16 §19: inside a turn Codex waits for this hook on every tool call, so it does the one thing it is for and ends.
  if (input.hook_event_name === "PostToolUse") { process.stdout.write(JSON.stringify(await adapter.afterTool(input).catch(() => ({}))) + String.fromCharCode(10)); return }
  // LLD 17 §4.4: the check before a tool call. Codex waits for it too, so it does that one thing and ends.
  if (input.hook_event_name === "PreToolUse") { process.stdout.write(JSON.stringify(await adapter.check(input).catch(() => ({}))) + String.fromCharCode(10)); return }
  await adapter.drain()
  const output = await adapter.handle(input)
  process.stdout.write(JSON.stringify(output) + "\n")
  // LLD 11: the turn's token counts, read from the rollout after the output above is written. Prints nothing; a failure
  // only leaves usage to be read next time (LLD 11 §7 A3, A5).
  // Not after a checkpoint block: the Stop that ends the checkpoint reads both, so its responses are seen after its prompt.
  if (typeof input.session_id === "string" && output.reason !== CHECKPOINT_TEXT) await meterEvent(store, input).catch(() => {})
}
const timeout = setTimeout(() => process.exit(0), process.argv.includes("--backfill") ? 120_000 : 12_000)
main().catch(() => { process.stderr.write("[masp] Codex hook unavailable; identity/context deferred\n") }).finally(() => { clearTimeout(timeout); process.exit(0) })
