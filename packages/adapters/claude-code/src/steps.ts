import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { stepKindOf, type StepReport } from "@masp/shared"

// LLD 16 §7.3, §7.7: what Claude Code's hooks show of a thread's turn, for its trail and for the status of what it does
// for other Agents. No model writes or reads any of it, and nothing here is returned to the model.

export interface ToolEvent { tool_name?: unknown; tool_input?: unknown; tool_response?: unknown }

// One finished tool call as a step: its kind, the path or the start of the command, and whether it failed. Never its
// output, and never more of its input than that. Pure.
export function stepOf(event: ToolEvent): NonNullable<StepReport["steps"]>[number] | undefined {
  if (typeof event.tool_name !== "string" || !event.tool_name) return undefined
  const input = (event.tool_input && typeof event.tool_input === "object" ? event.tool_input : {}) as Record<string, unknown>
  const target = [input.file_path, input.notebook_path, input.path, input.command, input.pattern, input.url, input.description].find((v) => typeof v === "string" && v) as string | undefined
  const response = (event.tool_response && typeof event.tool_response === "object" ? event.tool_response : {}) as Record<string, unknown>
  const failed = response.is_error === true || response.success === false || response.interrupted === true || (typeof response.exit_code === "number" && response.exit_code !== 0)
  return { kind: stepKindOf(event.tool_name), ...(target ? { target: target.slice(0, 400) } : {}), ...(failed ? { failed: true } : {}) }
}

// The text the model wrote, from the transcript's assistant records. The transcript's format is the host's own and may
// change: a line that does not parse is skipped, and a file that yields nothing leaves the caller its fallback. Pure.
export function textsFrom(lines: readonly string[]): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = []
  for (const line of lines) {
    if (!line.includes('"assistant"')) continue
    try {
      const record = JSON.parse(line) as { type?: unknown; uuid?: unknown; isSidechain?: unknown; message?: { content?: unknown } }
      if (record.type !== "assistant" || typeof record.uuid !== "string" || !Array.isArray(record.message?.content)) continue
      const text = (record.message.content as { type?: unknown; text?: unknown }[]).filter((p) => p.type === "text" && typeof p.text === "string").map((p) => String(p.text).trim()).filter(Boolean).join(" ")
      if (text) out.push({ id: record.uuid, text })
    } catch { /* a partial or foreign line */ }
  }
  return out
}

// The assistant text written since this session's last report: read from the end of the transcript, read-only, and
// remembered by the id of the last record given. At most the last 64 KB is looked at.
export function newTexts(dir: string, sessionID: string, transcript: string | undefined): string[] {
  if (!transcript || !existsSync(transcript)) return []
  try {
    const raw = readFileSync(transcript)
    const tail = raw.subarray(Math.max(0, raw.length - 64 * 1024)).toString("utf8").split("\n")
    const texts = textsFrom(tail)
    if (!texts.length) return []
    mkdirSync(join(dir, "trail"), { recursive: true })
    const mark = join(dir, "trail", sessionID.replace(/[^\w-]/g, "_") + ".json")
    let last: string | undefined
    try { last = (JSON.parse(readFileSync(mark, "utf8")) as { last?: string }).last } catch { last = undefined }
    const at = last ? texts.findIndex((t) => t.id === last) : -1
    const fresh = texts.slice(at + 1).slice(-8)
    if (fresh.length) writeFileSync(mark, JSON.stringify({ last: fresh.at(-1)!.id }))
    return fresh.map((t) => t.text.slice(0, 4000))
  } catch { return [] }
}
