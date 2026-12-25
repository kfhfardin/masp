// Entry point. Claude Code spawns `node hook.js` once per hook event with the event as JSON on stdin; `masp setup`
// runs `node hook.js --backfill` once with no stdin. Either way: drain what is pending, do the one thing, exit 0,
// print nothing (LLD §8.3). A MASP problem must never block Claude, so every path ends in exit 0.
import type { StepReport } from "@masp/shared"
import { newTexts, stepOf, type ToolEvent } from "./steps.js"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { LibraryHooks, checkDir, fileCheckState, home as userHomeDir, rebuildsContext, toolCallOf, ActivityReporter, CHECKPOINT_TEXT, PORT_SESSION_ENV, reportSteps, reportStepsTake, type ContextMark, ClaudeMeta, newestContext, readTail, FileStore, MainSpaceClient, RegistrationQueue, RosterClient, adapterHeaders, claudeConfigDir as claudeDir, maspDataDir, parseRoomApproval, parseTypedConfirmation, permissionsFor, roomApprovalLine, typedNotice, typedOutcome, CLIENT_TIMEOUT_MS, HOOK_CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { REQUIRES_USER_INTERACTION, TYPED_CONFIRMATION_NOTE, DEFAULT_SERVER } from "@masp/shared"
import { ClaudeRequestBuilder } from "./builder.js"
import { rewakeWait } from "./rewake.js"
// The rewake hook's timeout is 600 s (the installer); it stops waiting a little before.
const REWAKE_WAIT_MS = 570_000
import { HookDispatcher } from "./dispatch.js"
import { fileLogger } from "./log.js"
import { MASP_TOOL_PREFIX, preToolUseDecision, type PreToolUseCall } from "./pretooluse.js"
import { readHead, scanTranscripts } from "./scanner.js"
import { meterEvent, sweepUsage } from "./usage.js"
import { usageFromTranscript } from "./transcript.js"
import type { HookInput } from "./types.js"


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
  // LLD 16 §7.2: a Port session is not a thread. It is not registered, gets no context and no dispatch, and reports nothing.
  if (env[PORT_SESSION_ENV]) return
  const dir = adapterDir(env)
  mkdirSync(dir, { recursive: true })
  const log = fileLogger(join(dir, "hook.log"))
  try {
    const meta = readMeta(dir)
    const server = (env.MASP_SERVER ?? meta.server ?? DEFAULT_SERVER).replace(/\/+$/, "")
    const store = new FileStore(dir)
    const authHeaders = adapterHeaders("claude-code", join(dir, ".."), server)
    const client = new MainSpaceClient(server, CLIENT_TIMEOUT_MS, fetch, authHeaders)
    const queue = new RegistrationQueue({ client, store, log, retry: "next-drain" })
    const reporter = new ActivityReporter({ client, store, log })
    const builder = new ClaudeRequestBuilder(meta.hostVersion ?? "unknown")
    // LLD 17 §4.4: the check of rules and skills, the same on every host. `MASP_LIBRARY=off` leaves it out.
    const library = env.MASP_LIBRARY === "off" ? undefined : new LibraryHooks({ client: new MainSpaceClient(server, HOOK_CLIENT_TIMEOUT_MS, fetch, authHeaders), state: fileCheckState(checkDir(dir)), home: userHomeDir(env) })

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

    // LLD 14 §13.3: the background Stop hook (async, asyncRewake). One waiter per session: a newer Stop takes over. On a
    // message that may wake, print it on stderr and exit 2: Claude Code wakes the idle session with it.
    if (argv.includes("--rewake")) {
      const raw = await readStdin(1_000)
      let sessionID: string | undefined
      try { sessionID = (JSON.parse(raw) as { session_id?: string }).session_id } catch { sessionID = undefined }
      const rec = sessionID ? await store.getAgent(sessionID) : undefined
      if (!rec || permissionsFor(meta.permissions, server) !== "standing") return
      const token = String(Date.now()) + Math.random()
      const lock = join(dir, "rewake", rec.agentID.replace(/[^\w-]/g, "_"))
      mkdirSync(join(dir, "rewake"), { recursive: true })
      writeFileSync(lock, token)
      const current = () => { try { return readFileSync(lock, "utf8") === token } catch { return false } }
      const port = async () => (await fetch(`${server}/v1/port/enabled`, { signal: AbortSignal.timeout(2_000) })).ok
      const text = await rewakeWait(client, rec.agentID, { deadline: Date.now() + REWAKE_WAIT_MS, now: Date.now, current, port })
      if (text) { process.stderr.write(text + "\n"); process.exitCode = 2 }
      return
    }

    // LLD 11 §6.2: the watcher's pass over transcripts written during long turns. No hook event, nothing printed.
    if (argv.includes("--usage-sweep")) {
      if (meta.usage?.enabled !== false) await sweepUsage(claudeConfigDir(env), store, new MainSpaceClient(server, HOOK_CLIENT_TIMEOUT_MS, fetch, authHeaders), dir)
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
    // LLD 16 §7.3, §7.7: the turn's steps, for the thread's trail and the status of what it does for others. Sent out of band;
    // nothing of it is printed, so the model never sees it. A subagent's steps are its own Agent's.
    const stepsOf = async (report: StepReport) => {
      const rec = await store.getAgent((input as { agent_id?: string }).agent_id ?? input!.session_id)
      if (rec) await reportSteps(server, authHeaders(rec.agentID), rec.agentID, report, 2_000)
    }
    if ((input.hook_event_name as string) === "PostToolUse") {
      const step = stepOf(input as unknown as ToolEvent)
      const texts = newTexts(dir, input.session_id, input.transcript_path)
      const report: StepReport = { ...(step ? { steps: [step] } : {}), ...(texts.length ? { texts } : {}) }
      // LLD 16 §19: a session whose context told it its mark can be handed what another agent needs, inside this turn. The
      // text goes to standard error with exit code 2 (this hook is asyncRewake), and Claude Code shows it to the model.
      const rec = await store.getAgent((input as { agent_id?: string }).agent_id ?? input.session_id)
      // LLD 17 §9.1: a write into a rules or skill folder is catalogued at once, as this Agent's own.
      if (rec && library) { const done = input as unknown as ToolEvent; await library.after((input as { agent_id?: string }).agent_id ?? input.session_id, rec.agentID, input.cwd, toolCallOf(String(done.tool_name ?? ""), done.tool_input)).catch((e) => log.debug("catalogue after a write failed", e)) }
      if (rec && (rec.meta?.contextMark as ContextMark | undefined)?.midturn) {
        const handin = await reportStepsTake(server, authHeaders(rec.agentID), rec.agentID, report, 2_000)
        if (handin) { process.stderr.write(handin + String.fromCharCode(10)); process.exitCode = 2 }
      } else if (step || texts.length) await stepsOf(report)
      return
    }
    if (input.hook_event_name === "UserPromptSubmit") await stepsOf({ turn: "start" })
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
      onStart: library ? async (sessionID, start) => { const rec = await store.getAgent(sessionID); if (rec) await library.start(sessionID, rec.agentID, start.cwd, rebuildsContext(start.source)) } : undefined,
    })
    // LLD 14 §4.6 (Q16): the human's typed confirmation. Exactly `masp allow <code>` or `masp deny <code>` is taken here,
    // relayed under this host's adapter credential and blocked, so it costs no model turn; `reason` is shown to the user only.
    const typed = input.hook_event_name === "UserPromptSubmit" ? parseTypedConfirmation((input as { prompt?: unknown }).prompt) : undefined
    if (typed) {
      const rec = await store.getAgent(input.session_id)
      const result = rec ? await client.typedAnswer(rec.agentID, typed.code, typed.decision) : { status: "unknown_code" }
      process.stdout.write(JSON.stringify({ decision: "block", reason: typedOutcome(result) }) + "\n")
      return
    }
    // LLD 14 §13.4: `approved`, typed by the user, lets the rooms this Agent owns continue past the budget's hold. The prompt is
    // not blocked or sent anywhere; it reaches the model as usual, with one line for the user and the same line for the model.
    const prompt = input.hook_event_name === "UserPromptSubmit" ? (input as { prompt?: unknown }).prompt : undefined
    const owner = parseRoomApproval(prompt) ? await store.getAgent(input.session_id) : undefined
    const approvedLine = owner ? roomApprovalLine(await client.continueRooms(owner.agentID)) : undefined
    let out = await dispatcher.handle(input)
    if (input.hook_event_name === "PreToolUse") {
      const tool = input as unknown as PreToolUseCall & { agent_id?: string }
      if (!tool.tool_name?.startsWith(MASP_TOOL_PREFIX)) {
        // LLD 17 §4.4: the check before every tool call. A rule's text or a pointer to a skill section goes to the model with
        // the call; a held-back call is refused once with it as the reason. The call itself is never rewritten.
        const who = tool.agent_id ?? input.session_id
        const bound = library && tool.tool_name ? await store.getAgent(who) : undefined
        const check = bound ? await library!.before(who, bound.agentID, input.cwd, toolCallOf(tool.tool_name!, tool.tool_input)).catch(() => undefined) : undefined
        if (check?.hold) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: check.text } }) + "\n")
        else if (check?.text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: check.text } }) + "\n")
        return
      }
      // Bind to the host event's session/subagent, never to a model-supplied identity. This grants tool identity only;
      // `preToolUseDecision` says when Claude Code's own permission layer stays in force (LLD 10 §6).
      const rec = await store.getAgent(tool.agent_id ?? input.session_id)
      const token = rec ? await client.sessionToken(rec.agentID) : undefined
      const out = preToolUseDecision(tool, rec && token ? { agentID: rec.agentID, token } : undefined, permissionsFor(meta.permissions, server))
      // LLD 14 §4.6: dontAsk refuses a tool that requires the user (the secret tools) before MASP can show its form. MASP
      // prepares the proposal itself, shows the human a typed-confirmation code (systemMessage reaches the user only) and
      // tells the model only that the confirmation is waiting.
      const name = tool.tool_name.slice(MASP_TOOL_PREFIX.length)
      if (rec && out?.permissionDecision === "allow" && tool.permission_mode === "dontAsk" && (REQUIRES_USER_INTERACTION as readonly string[]).includes(name)) {
        const prepared = await client.subspaceCall(name, { ...tool.tool_input }, rec.agentID) as { status?: unknown; approval_id?: unknown }
        const code = prepared?.status === "approval_required" && typeof prepared.approval_id === "string" ? await client.typedCode(rec.agentID, prepared.approval_id) : undefined
        const reason = code ? "MASP: this needs your user's confirmation, which Claude Code's dontAsk mode does not show. " + TYPED_CONFIRMATION_NOTE : "MASP completed or refused this call itself: " + JSON.stringify(prepared).slice(0, 2_000)
        process.stdout.write(JSON.stringify({ ...(code ? { systemMessage: typedNotice({ agent_handle: "this session", code: code.code, prompt: code.prompt }).body } : {}), hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n")
        return
      }
      if (out) process.stdout.write(JSON.stringify({ hookSpecificOutput: out }) + "\n")
      return
    }
    await queue.idle(5_000)
    // LLD 17: when a task arrives, the entries whose words it says; before a turn ends, what must be true of the work.
    const self = library ? await store.getAgent(input.session_id) : undefined
    const taskLines = self && input.hook_event_name === "UserPromptSubmit" && typeof prompt === "string" ? await library!.prompt(input.session_id, self.agentID, prompt).catch(() => "") : ""
    if (self && input.hook_event_name === "Stop" && out?.reason !== CHECKPOINT_TEXT) {
      const verify = await library!.end(input.session_id, self.agentID).catch(() => "")
      if (verify) out = { ...out, decision: "block", reason: [out?.decision === "block" ? out.reason : undefined, verify].filter(Boolean).join("\n\n") }
    }
    // The only stdout this script ever produces: documented hook JSON, on the events Claude Code reads it from.
    const additional = [out?.additionalContext, approvedLine, taskLines].filter(Boolean).join("\n\n")
    if ((additional || out?.systemMessage) && (input.hook_event_name === "SessionStart" || input.hook_event_name === "UserPromptSubmit")) {
      // `systemMessage` is shown to the user only (LLD 13 §7.2); `additionalContext` reaches the model.
      const system = input.hook_event_name === "SessionStart" && out?.systemMessage ? { systemMessage: out.systemMessage } : approvedLine ? { systemMessage: approvedLine } : {}
      const context = additional ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: additional } } : {}
      process.stdout.write(JSON.stringify({ ...system, ...context }) + "\n")
    } else if (out?.compactInstructions && input.hook_event_name === "PreCompact") {
      // PreCompact: plain stdout becomes instructions for the summary (under the host's 10,000-character cap).
      process.stdout.write(out.compactInstructions + "\n")
    } else if (out?.decision === "block" && input.hook_event_name === "Stop") {
      process.stdout.write(JSON.stringify({ decision: "block", reason: out.reason }) + "\n")
    }
    // LLD 16: what the model wrote last, and the end of the turn unless this Stop was held open for something pending.
    if (input.hook_event_name === "Stop") {
      const fresh = newTexts(dir, input.session_id, input.transcript_path)
      const last = (input as { last_assistant_message?: unknown }).last_assistant_message
      const texts = fresh.length ? fresh : typeof last === "string" && last.trim() ? [last] : []
      await stepsOf({ ...(texts.length ? { texts } : {}), ...(out?.decision === "block" ? {} : { turn: "end" as const }) })
    }
    // LLD 11: the turn's token counts, read from the transcript after the answer above is written. Prints nothing; a failure
    // here only leaves usage to be read next time (LLD 11 §7 A3, A5).
    // Not after a checkpoint block: the Stop that ends the checkpoint reads both, so its requests are seen after its reason.
    if (meta.usage?.enabled !== false && out?.reason !== CHECKPOINT_TEXT) await meterEvent(input, store, new MainSpaceClient(server, HOOK_CLIENT_TIMEOUT_MS, fetch, authHeaders), dir).catch((e) => log.debug("usage not reported", e))
  } catch (e) {
    log.error("hook failed", e)
  }
}

main(process.argv.slice(2), process.env).then(
  () => process.exit(process.exitCode === 2 ? 2 : 0),   // 2 only from the rewake hook, which wakes the session with its stderr
  () => process.exit(0),
)
