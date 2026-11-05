// Entry point. Claude Code spawns `node hook.js` once per hook event with the event as JSON on stdin; `masp setup`
// runs `node hook.js --backfill` once with no stdin. Either way: drain what is pending, do the one thing, exit 0,
// print nothing (LLD §8.3). A MASP problem must never block Claude, so every path ends in exit 0.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ActivityReporter, FileStore, MainSpaceClient, RegistrationQueue, RosterClient, adapterHeaders } from "@masp/adapter-core"
import { ClaudeRequestBuilder } from "./builder.js"
import { HookDispatcher } from "./dispatch.js"
import { fileLogger } from "./log.js"
import { readHead, scanTranscripts } from "./scanner.js"
import type { HookInput } from "./types.js"

const DEFAULT_SERVER = "http://127.0.0.1:8787"

interface Meta {
  server?: string
  hostVersion?: string
  roster?: { enabled?: boolean; maxLines?: number; shareWork?: boolean }
  dispatch?: { enabled?: boolean; wakeBudget?: number }
}

function home(env: NodeJS.ProcessEnv): string {
  return env.HOME ?? env.USERPROFILE ?? homedir()
}

export function adapterDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.MASP_DATA_DIR ?? join(home(env), ".masp"), "claude-code")
}

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ?? join(home(env), ".claude")
}

function readMeta(dir: string): Meta {
  try {
    const f = join(dir, "meta.json")
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Meta) : {}
  } catch {
    return {}
  }
}

async function readStdin(timeoutMs: number): Promise<string> {
  if (process.stdin.isTTY) return ""
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    const done = () => resolve(Buffer.concat(chunks).toString("utf8"))
    const t = setTimeout(done, timeoutMs)
    process.stdin.on("data", (c: Buffer) => chunks.push(c))
    process.stdin.on("end", () => { clearTimeout(t); done() })
    process.stdin.on("error", () => { clearTimeout(t); done() })
  })
}

async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const dir = adapterDir(env)
  mkdirSync(dir, { recursive: true })
  const log = fileLogger(join(dir, "hook.log"))
  try {
    const meta = readMeta(dir)
    const server = (env.MASP_SERVER ?? meta.server ?? DEFAULT_SERVER).replace(/\/+$/, "")
    const store = new FileStore(dir)
    const authHeaders = adapterHeaders("claude-code", join(dir, ".."), server)
    const client = new MainSpaceClient(server, 5_000, fetch, authHeaders)
    const queue = new RegistrationQueue({ client, store, log, retry: "next-drain" })
    const reporter = new ActivityReporter({ client, store, log })
    const builder = new ClaudeRequestBuilder(meta.hostVersion ?? "unknown")

    if (argv.includes("--backfill")) {
      await queue.drain(2_000)
      const marker = join(dir, "backfill.json")
      const previous = existsSync(marker) ? (JSON.parse(readFileSync(marker, "utf8")) as { newestMtimeMs?: number }) : {}
      const known = async (id: string) => Boolean((await store.getAgent(id)) ?? (await store.getPending(id)))
      const result = await scanTranscripts(claudeConfigDir(env), { known, sinceMtimeMs: argv.includes("--full") ? undefined : previous.newestMtimeMs })
      for (const s of result.summaries) await queue.enqueue(builder.fromTranscript(s))
      await queue.idle(120_000)
      writeFileSync(marker, JSON.stringify({ at: Date.now(), scanned: result.scanned, enqueued: result.summaries.length, newestMtimeMs: result.newestMtimeMs }, null, 2) + "\n")
      log.info(`backfill: scanned ${result.scanned}, enqueued ${result.summaries.length}`)
      return
    }

    const raw = await readStdin(1_000)
    let input: HookInput | undefined
    try {
      const v: unknown = raw.trim() ? JSON.parse(raw) : undefined
      if (typeof v === "object" && v !== null && typeof (v as HookInput).session_id === "string" && typeof (v as HookInput).hook_event_name === "string") input = v as HookInput
    } catch {
      input = undefined
    }
    await queue.drain(2_000)
    if (!input) return
    if (typeof input.cwd !== "string") input.cwd = process.cwd()
    const rosterOn = meta.roster?.enabled !== false
    const dispatcher = new HookDispatcher({
      store, queue, reporter, builder, log,
      readHead: (p) => (existsSync(p) ? readHead(p) : undefined),
      roster: rosterOn ? new RosterClient({ base: server, timeoutMs: 3_000, log, cacheMs: 0, authHeaders }) : undefined,
      rosterMaxLines: meta.roster?.maxLines,
      dispatch: meta.dispatch?.enabled === false ? undefined : client,
      wakeBudget: meta.dispatch?.wakeBudget,
    })
    const out = await dispatcher.handle(input)
    if (input.hook_event_name === "PreToolUse") {
      const tool = input as unknown as { tool_name?: string; tool_input?: Record<string, unknown>; agent_id?: string }
      if (!tool.tool_name?.startsWith("mcp__masp__")) return
      const nativeID = tool.agent_id ?? input.session_id
      const rec = await store.getAgent(nativeID)
      const token = rec ? await client.sessionToken(rec.agentID) : undefined
      if (!token) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "MASP cannot bind this thread. Registration/authentication must complete first." } }) + "\n")
        return
      }
      // Bind to the host event's session/subagent, never to a model-supplied identity. This grants
      // tool identity only: native MCP elicitation separately asks the user for participation consent.
      // LLD 10 D3: changed input without a permission decision is refused by Claude Code's auto mode before MASP's own
      // confirmation can appear. "allow" lets this MASP call run; it approves nothing in MASP, whose form still asks the user.
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "MASP binds this call to your session; MASP asks you separately before anything is shared.", updatedInput: { ...tool.tool_input, agent_id: rec!.agentID, agent_token: token } } }) + "\n")
      return
    }
    await queue.idle(5_000)
    // The only stdout this script ever produces: documented hook JSON, on the events Claude Code reads it from.
    if (out?.additionalContext && (input.hook_event_name === "SessionStart" || input.hook_event_name === "UserPromptSubmit")) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: out.additionalContext } }) + "\n")
    } else if (out?.decision === "block" && input.hook_event_name === "Stop") {
      process.stdout.write(JSON.stringify({ decision: "block", reason: out.reason }) + "\n")
    }
  } catch (e) {
    log.error("hook failed", e)
  }
}

main(process.argv.slice(2), process.env).then(
  () => process.exit(0),
  () => process.exit(0),
)
