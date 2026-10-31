import { CodexAdapter } from "./adapter.js"
import { enrollment } from "./state.js"
import { writeJson, dataDir } from "./state.js"
import { join } from "node:path"

async function main(): Promise<void> {
  const store = enrollment(), adapter = new CodexAdapter(store)
  await adapter.drain()
  if (process.argv.includes("--backfill")) {
    const path = join(dataDir(), "codex/stores", store.id + ".backfill.json")
    try { await adapter.backfill(); writeJson(path, { at: Date.now(), status: "complete" }) }
    catch { writeJson(path, { at: Date.now(), status: "history_deferred" }); throw new Error("HISTORY_DEFERRED") }
    return
  }
  let text = ""
  for await (const chunk of process.stdin) { text += String(chunk); if (text.length > 2_000_000) throw new Error("HOOK_TOO_LARGE") }
  const output = await adapter.handle(JSON.parse(text))
  process.stdout.write(JSON.stringify(output) + "\n")
}
const timeout = setTimeout(() => process.exit(0), process.argv.includes("--backfill") ? 120_000 : 12_000)
main().catch(() => { process.stderr.write("[masp] Codex hook unavailable; identity/context deferred\n") }).finally(() => { clearTimeout(timeout); process.exit(0) })
