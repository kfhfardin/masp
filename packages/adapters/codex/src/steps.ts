import { stepKindOf, type StepReport } from "@masp/shared"
import type { LineAt } from "@masp/adapter-core"

// LLD 16 §7.3, §7.7: what a Codex thread did in the turn that just ended, read from the tail of its rollout after the hook's
// output is written. Codex has no hook for each tool call, so the steps of a turn are known at its end, not as they happen
// (a stated host limit). The rollout's records are the host's own and may change: a line that does not parse is skipped.

interface Item { type?: unknown; payload?: { type?: unknown; role?: unknown; name?: unknown; arguments?: unknown; content?: unknown; action?: { command?: unknown }; status?: unknown } }

// The steps and the text of the last turn in these lines: everything after the last `task_started`. Never a tool's output,
// and of its input only the path or the start of the command. Pure.
export function turnFromRollout(lines: readonly LineAt[]): { steps: NonNullable<StepReport["steps"]>; texts: string[] } {
  let from = 0
  for (let i = 0; i < lines.length; i++) if (lines[i]!.text.includes('"type":"event_msg"') && lines[i]!.text.includes('"task_started"')) from = i + 1
  const steps: NonNullable<StepReport["steps"]> = [], texts: string[] = []
  for (const { text } of lines.slice(from)) {
    if (!text.startsWith("{") || !text.includes('"response_item"')) continue
    let item: Item
    try { item = JSON.parse(text) as Item } catch { continue }
    const p = item.payload
    if (!p) continue
    if (p.type === "function_call" && typeof p.name === "string") {
      let args: Record<string, unknown> = {}
      try { args = typeof p.arguments === "string" ? JSON.parse(p.arguments) as Record<string, unknown> : {} } catch { args = {} }
      const command = Array.isArray(args.command) ? args.command.join(" ") : args.command ?? args.cmd
      const target = [args.path, args.file_path, command, args.pattern, args.query].find((v) => typeof v === "string" && v) as string | undefined
      const kind = /^(shell|exec|local_shell|container\.exec|exec_command)/.test(p.name) ? "command" : stepKindOf(p.name)
      if (steps.length < 200) steps.push({ kind, ...(target ? { target: target.slice(0, 400) } : {}) })
    } else if (p.type === "local_shell_call") {
      const command = Array.isArray(p.action?.command) ? p.action.command.join(" ") : undefined
      if (steps.length < 200) steps.push({ kind: "command", ...(command ? { target: command.slice(0, 400) } : {}), ...(p.status === "failed" ? { failed: true } : {}) })
    } else if (p.type === "message" && p.role === "assistant" && Array.isArray(p.content)) {
      const said = (p.content as { type?: unknown; text?: unknown }[]).filter((c) => c.type === "output_text" && typeof c.text === "string").map((c) => String(c.text).trim()).filter(Boolean).join(" ")
      if (said && texts.length < 8) texts.push(said.slice(0, 4000))
    }
  }
  return { steps, texts }
}
