// Entry point. Claude Code spawns `node hook.js` once per hook event with the event as JSON on stdin; `masp setup`
// runs `node hook.js --backfill` once with no stdin. Either way: drain what is pending, do the one thing, exit 0,
// print nothing (LLD §8.3). A MASP problem must never block Claude, so every path ends in exit 0.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ActivityReporter, CHECKPOINT_TEXT, ClaudeMeta, newestContext, readTail, FileStore, MainSpaceClient, RegistrationQueue, RosterClient, adapterHeaders, claudeConfigDir as claudeDir, maspDataDir, permissionsFor } from "@masp/adapter-core"
import { ClaudeRequestBuilder } from "./builder.js"
import { HookDispatcher } from "./dispatch.js"
import { fileLogger } from "./log.js"
import { MASP_TOOL_PREFIX, preToolUseDecision, type PreToolUseCall } from "./pretooluse.js"
import { readHead, scanTranscripts } from "./scanner.js"
import { meterEvent, sweepUsage } from "./usage.js"
import { usageFromTranscript } from "./transcript.js"
import type { HookInput } from "./types.js"

const DEFAULT_SERVER = "http://127.0.0.1:8787"

export function adapterDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(maspDataDir(env), "claude-code")
}

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return claudeDir(env)
}

// meta.json as the installer wrote it; anything unreadable or malformed means the defaults.
function readMeta(dir: string): ClaudeMeta {
  try {
    const f = join(dir, "meta.json")
    const parsed = existsSync(f) ? ClaudeMeta.safeParse(JSON.parse(readFileSync(f, "utf8"))) : undefined
    return parsed?.success ? parsed.data : {}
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

    // LLD 11 §6.2: the watcher's pass over transcripts written during long turns. No hook event, nothing printed.
    if (argv.includes("--usage-sweep")) {
      if (meta.usage?.enabled !== false) await sweepUsage(claudeConfigDir(env), store, new MainSpaceClient(server, 2_000, fetch, authHeaders), dir)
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
      idle: client,
      // LLD 13 §7.2 step 4: needs the usage records (the budget counts what the Agent consumed), so it follows them.
      checkpoint: meta.usage?.enabled === false ? undefined : { client, context: (p) => newestContext(usageFromTranscript(readTail(p))) },
    })
    const out = await dispatcher.handle(input)
    if (input.hook_event_name === "PreToolUse") {
      const tool = input as unknown as PreToolUseCall & { agent_id?: string }
      if (!tool.tool_name?.startsWith(MASP_TOOL_PREFIX)) return
      // Bind to the host event's session/subagent, never to a model-supplied identity. This grants tool identity only;
      // `preToolUseDecision` says when Claude Code's own permission layer stays in force (LLD 10 §6).
      const rec = await store.getAgent(tool.agent_id ?? input.session_id)
      const token = rec ? await client.sessionToken(rec.agentID) : undefined
      const out = preToolUseDecision(tool, rec && token ? { agentID: rec.agentID, token } : undefined, permissionsFor(meta.permissions, server))
      if (out) process.stdout.write(JSON.stringify({ hookSpecificOutput: out }) + "\n")
      return
    }
    await queue.idle(5_000)
    // The only stdout this script ever produces: documented hook JSON, on the events Claude Code reads it from.
    if ((out?.additionalContext || out?.systemMessage) && (input.hook_event_name === "SessionStart" || input.hook_event_name === "UserPromptSubmit")) {
      // `systemMessage` is shown to the user only (LLD 13 §7.2); `additionalContext` reaches the model.
      const system = input.hook_event_name === "SessionStart" && out.systemMessage ? { systemMessage: out.systemMessage } : {}
      const context = out.additionalContext ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: out.additionalContext } } : {}
      process.stdout.write(JSON.stringify({ ...system, ...context }) + "\n")
    } else if (out?.compactInstructions && input.hook_event_name === "PreCompact") {
      // PreCompact: plain stdout becomes instructions for the summary (under the host's 10,000-character cap).
      process.stdout.write(out.compactInstructions + "\n")
    } else if (out?.decision === "block" && input.hook_event_name === "Stop") {
      process.stdout.write(JSON.stringify({ decision: "block", reason: out.reason }) + "\n")
    }
    // LLD 11: the turn's token counts, read from the transcript after the answer above is written. Prints nothing; a failure
    // here only leaves usage to be read next time (LLD 11 §7 A3, A5).
    // Not after a checkpoint block: the Stop that ends the checkpoint reads both, so its requests are seen after its reason.
    if (meta.usage?.enabled !== false && out?.reason !== CHECKPOINT_TEXT) await meterEvent(input, store, new MainSpaceClient(server, 2_000, fetch, authHeaders), dir).catch((e) => log.debug("usage not reported", e))
  } catch (e) {
    log.error("hook failed", e)
  }
}

main(process.argv.slice(2), process.env).then(
  () => process.exit(0),
  () => process.exit(0),
)
