import { PORT_NOTICE_REF } from "@masp/shared"
import { LibraryHooks, home, memoryCheckState, ActivityReporter, DispatchPoller, MainSpaceClient, claimAndDeliver, PORT_AGENT_ENV, PORT_ANSWER_ENV, PORT_KEY_ENV, PORT_SESSION_ENV, PORT_SESSION_TITLE, RegistrationQueue, RosterClient, consoleLogger, renderContext, adapterHeaders, maspDataDir, parseRoomApproval, parseTypedConfirmation, roomApprovalLine, typedOutcome } from "@masp/adapter-core"
// Types only: `Plugin.define` returns its argument, so the bundle imports nothing from OpenCode's SDK at run time and
// masp-adapter needs no runtime dependency (the SDK pulls in about 270 packages).
import type { Plugin } from "@opencode/plugin"
import { Backfill, BackfillUnsupported } from "./backfill.js"
import { RegistrationBuilder } from "./builder.js"
import { appendText, buildSystemPart, repeatAnchor, userTurns } from "./context.js"
import { confirmParticipation } from "./consent.js"
import { Coalescer, SessionStatusMap, WakeBudget, makeBatchDeliverer, makeDeliverer } from "./deliver.js"
import { SessionFilter } from "./filter.js"
import { IdleController } from "./idle.js"
import { httpSessionLister, readServiceRegistration } from "./lister.js"
import { parseOptions } from "./options.js"
import { PluginStore } from "./store.js"
import { RPC_DEFINITION, discoveryTools, registerTools, rpcHandlers } from "./tools.js"
import { StepSender } from "./steps.js"
import { portAllows } from "./port.js"
import { openCodeCall } from "./library.js"


const log = consoleLogger("[masp]")
const TURN_ENDS = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])
import type { PluginHost, Registration, SessionContextLike, SessionInfo } from "./types.js"
import { SessionWatcher } from "./watcher.js"
import { UsageSender, usageFromEvent } from "./usage.js"

const plugin: Plugin.Plugin = {
  id: "masp",
  async setup(ctx) {
    // ctx is OpenCode's full Context; PluginHost is the slice this plugin uses (types.ts).
    const host = ctx as unknown as PluginHost
    const options = parseOptions(host.options, log.warn)
    // LLD 16 §7.2: inside a Port session (`opencode run` started by the adapter worker) this plugin is the Port's hands and
    // nothing else. The session is not a thread: it is not registered, gets no context and no dispatch, and reports nothing.
    // Its MASP tools act as the thread the Port serves, under the Port's own key; anything that could change a file or run a
    // command is refused, not asked about.
    const portKey = process.env[PORT_KEY_ENV], portAgent = process.env[PORT_AGENT_ENV]
    if (process.env[PORT_SESSION_ENV]) {
      // A Port session that cannot be held to reading and the MASP tools does not run at all.
      // LLD 16 §19: a one-step Port only replies. It gets no MASP tool and every action is refused.
      if (process.env[PORT_ANSWER_ENV]) {
        if (typeof host.permission?.hook !== "function") { log.warn("port session cannot be confined; ending it"); process.exit(3) }
        const refuse = await host.permission.hook("evaluate", event => { event.effect = "deny" })
        return () => { void refuse.dispose().catch(() => {}) }
      }
      if (!portKey || !portAgent || !host.tool || typeof host.permission?.hook !== "function") { log.warn("port session cannot be confined; ending it"); process.exit(3) }
      const portClient = new MainSpaceClient(options.server, options.requestTimeoutMs, fetch, () => ({ authorization: `Bearer ${portKey}` }))
      const portStore = { getAgent: async () => ({ agentID: portAgent, registeredAt: 0 }) } as unknown as PluginStore
      const portRegistrations: Registration[] = []
      portRegistrations.push(await host.permission.hook("evaluate", event => { event.effect = portAllows(event.action, event.resources ?? [], host.location.directory) ? "allow" : "deny" }))
      portRegistrations.push(await host.tool.transform((editor) => registerTools(editor, discoveryTools({ client: portClient, store: portStore, log, host }))))
      if (host.tool.reload) await host.tool.reload().catch(() => undefined)
      return () => { for (const r of portRegistrations) void r.dispose().catch(() => {}) }
    }
    const store = new PluginStore(host.storage)
    const authHeaders = adapterHeaders("opencode", options.dataDir ?? maspDataDir(), options.server)
    const client = new MainSpaceClient(options.server, options.requestTimeoutMs, fetch, authHeaders)
    const queue = new RegistrationQueue({ client, store, log })
    // LLD 17 §4.4: the check of rules and skills, the same on every host. Its records live with this process: after a
    // restart a rule may be handed over once more, never less. `MASP_LIBRARY=off` leaves the check out.
    const library = process.env.MASP_LIBRARY === "off" ? undefined : new LibraryHooks({ client, state: memoryCheckState(), home: home() })
    const directories = new Map<string, string>()
    const directoryOf = async (sessionID: string) => {
      let directory = directories.get(sessionID)
      if (!directory) { directory = (await host.session.get({ sessionID })).location.directory; directories.set(sessionID, directory) }
      return directory
    }
    // Before a turn ends, what must be true of the work (§6.5). OpenCode has no hook that holds a turn's end back, so the
    // verifications are queued as one message: the session takes one more turn for them, once.
    const verifyAtEnd = async (sessionID: string) => {
      const rec = await store.getAgent(sessionID)
      if (!library || !rec || typeof host.session.synthetic !== "function") return
      const text = await library.end(sessionID, rec.agentID)
      if (text) await host.session.synthetic({ sessionID, text, description: "MASP verification", delivery: "queue" })
    }
    const builder = new RegistrationBuilder(host.app.version)
    const filter = new SessionFilter(host.location.directory)

    // A session OpenCode already had when this plugin started (`opencode run`, a restart, an upgrade) says once that it has
    // this plugin's tools, before its first context block is built (`RegistrationQueue.claimTools`).
    const claimTools = async (sessionID: string) => {
      try { await queue.claimTools(builder.build(await host.session.get({ sessionID }), "live")) } catch (e) { log.debug("tools claim failed", e) }
    }

    const considerLive = async (sessionID: string) => {
      if (await store.getAgent(sessionID)) return
      if (await store.getPending(sessionID)) return
      const session = await host.session.get({ sessionID })
      if (!filter.acceptsLive(session) || session.title === PORT_SESSION_TITLE) return
      await queue.enqueue(builder.build(session, "live"))
    }

    // 1. retry anything left over from a previous run
    const leftover = await queue.drain()
    if (leftover > 0) log.info(`retrying ${leftover} pending registration(s)`)

    // 2. backfill: every session OpenCode already has, all projects, subagents included (A9).
    //    Runtimes without ctx.session.list (< 2.2.0) are listed through the service's own HTTP API instead.
    try {
      const reg = typeof host.session.list === "function" ? undefined : readServiceRegistration()
      if (reg) log.info(`runtime has no session.list; backfilling through ${reg.url}/api/session`)
      const fallbackLister = reg ? httpSessionLister(reg) : undefined
      const count = await new Backfill({ host, store, builder, queue, log, fallbackLister }).run()
      if (count > 0) log.info(`backfill enqueued ${count} session(s)`)
    } catch (e) {
      if (e instanceof BackfillUnsupported) log.warn(`${e.message}; only sessions created from now on will be registered`)
      else log.warn("backfill incomplete; will retry on next start", e)
    }

    // 3. live: every new session from now on, subagents included (REG-7); plus activity so presence stays true
    const activity = new ActivityReporter({ client, store, log })
    const statuses = new SessionStatusMap()
    const watcher = new SessionWatcher(host, log)
    // Sessions whose context was just compacted: their next primary request refetches the table, after the
    // compaction report, so it carries the recovery digest (LLD 09).
    const compacted = new Map<string, Promise<unknown>>()
    const turns = new Map<string, number>()
    // LLD 11: each step's tokens, from the event OpenCode already sends, kept per session and sent when it goes idle or every
    // 30 seconds. Out of band: nothing here is in a request path and nothing is added to any request (LLD 11 §7 A10).
    const usage = options.usage.enabled ? new UsageSender(client, store, log) : undefined
    const adding = new Map<string, Promise<void>>()   // per session, the samples still being added, in event order
    const models = new Map<string, Promise<SessionInfo["model"]>>()
    const modelOf = (sessionID: string) => {
      if (!models.has(sessionID)) models.set(sessionID, host.session.get({ sessionID }).then(s => s.model).catch(() => undefined))
      return models.get(sessionID)!
    }
    // LLD 13 §6: keep a stopped session's cache warm through a short break, then close it out while it is still warm. Needs the
    // host's synthetic turns and the usage the plan is computed from.
    const idle = options.dispatch.enabled && options.usage.enabled && typeof host.session.synthetic === "function"
      ? new IdleController({ host, client, agentOf: (id) => store.getAgent(id).then(r => r?.agentID), isIdle: (id) => statuses.get(id) === "idle", log })
      : undefined
    // LLD 14 §13.4: sessions in a turn the deliverer started for a continuous room's message; its requests are `room`.
    const roomTurns = new Set<string>()
    // LLD 16 §7.3: the turn's steps and text, for the session's trail. Out of band, in batches.
    const steps = new StepSender({ server: options.server, headers: (agentID) => authHeaders(agentID), agentOf: (id) => store.getAgent(id).then(r => r?.agentID), log })
    watcher.start({
      onEvent: (sessionID, type, data) => {
        steps.onEvent(sessionID, type, data as Record<string, unknown> | undefined)
        if (type === "session.execution.succeeded") void verifyAtEnd(sessionID).catch((e) => log.debug(`verifications for ${sessionID} not given`, e))
        if (TURN_ENDS.has(type)) void (adding.get(sessionID) ?? Promise.resolve()).then(() => roomTurns.delete(sessionID))
        if (!idle) return
        // The plan reads the Agent's usage, so the turn that just ended is reported first, including a sample still waiting
        // for its model lookup (the end of the turn can arrive before it).
        if (type === "session.idle" || TURN_ENDS.has(type)) void (adding.get(sessionID) ?? Promise.resolve()).then(() => usage?.flush(sessionID)).then(() => idle.onEvent(sessionID, type, data))
        else idle.onEvent(sessionID, type, data)
      },
      onUsage: (sessionID, event) => {
        if (!usage) return
        const kind = idle?.kindOf(sessionID) ?? (roomTurns.has(sessionID) ? "room" as const : undefined)
        const added = Promise.all([adding.get(sessionID), modelOf(sessionID)]).then(([, model]) => {          const item = usageFromEvent(event, model)
          if (item && kind && item.sample.kind === "turn") item.sample.kind = kind
          if (item) usage.add(sessionID, item)
          if (statuses.get(sessionID) === "idle") void usage.flush(sessionID)
        }).catch((e) => log.debug(`usage sample for ${sessionID} dropped`, e))
        adding.set(sessionID, added)
        void added.finally(() => { if (adding.get(sessionID) === added) adding.delete(sessionID) })
      },
      onCreated: (data) => void considerLive(data.sessionID).catch((e) => log.warn(`could not consider ${data.sessionID}`, e)),
      onRenamed: (sessionID, title) => void activity.report(sessionID, title).catch((e) => log.debug(`title for ${sessionID} failed`, e)),
      onActivity: (sessionID, type) => {
        statuses.note(sessionID, type)
        if (type === "session.idle") void usage?.flush(sessionID)
        void activity.report(sessionID).catch((e) => log.debug(`activity for ${sessionID} failed`, e))
      },
      onCompacted: (sessionID) => {
        compacted.set(sessionID, activity.report(sessionID, undefined, { compacted: true }).catch((e) => log.debug(`compaction for ${sessionID} failed`, e)))
      },
    })

    // 4. Box 2, D6: the identity line and the active table, added to a user turn at the end of the context (LLD 05 §7.1).
    //    The user's own words are never reported (LLD 09 §16). Older runtimes without session.hook get no table.
    const registrations: Registration[] = []
    if (typeof host.permission?.hook === "function") registrations.push(await host.permission.hook("evaluate", async event => {
      if (event.action === "masp.consent" && typeof event.metadata?.maspApprovalID === "string" && event.effect !== "deny") { event.effect = "ask"; return }
      // LLD 17 §4.4: the check before every tool call. OpenCode asks its permission step before each call and waits for
      // this answer. A rule's text or a pointer to a skill section is steered into the running turn; a held-back call is
      // refused once, and only when its reason reached the turn. A check that fails changes nothing.
      const call = library && event.effect !== "deny" ? openCodeCall(event.action, event.resources ?? []) : undefined
      if (!call) return
      try {
        const rec = await store.getAgent(event.sessionID)
        if (!rec) return
        const directory = await directoryOf(event.sessionID)
        const out = await library!.before(event.sessionID, rec.agentID, directory, call)
        const steered = Boolean(out.text) && typeof host.session.synthetic === "function"
        if (steered) await host.session.synthetic!({ sessionID: event.sessionID, text: out.text, description: "MASP rules and skills", delivery: "steer" })
        if (out.hold && steered) { event.effect = "deny"; return }
        // A write into a rules or skill folder is catalogued as soon as the host has made it.
        if (call.write) setTimeout(() => { void library!.after(event.sessionID, rec.agentID, directory, call).catch((e) => log.debug("catalogue after a write failed", e)) }, 1_500).unref?.()
      } catch (e) { log.debug("check before a tool call failed", e) }
    }))
    // LLD 14 §4.6 (Q16): the human's typed confirmation. OpenCode's prompt hook cannot drop a prompt, so the exact line
    // `masp allow <code>` / `masp deny <code>` is relayed and replaced by its outcome: one short turn, and never the code.
    if (typeof host.session.hook === "function") {
      try {
        registrations.push(await host.session.hook("prompt", async (p) => {
          // LLD 14 §13.4: `approved` lets the rooms this Agent owns continue past the budget's hold. The prompt stays as typed;
          // the line goes after it, so the model sees both.
          if (parseRoomApproval(p.prompt?.text)) {
            const owner = await store.getAgent(p.sessionID)
            const line = owner ? roomApprovalLine(await client.continueRooms(owner.agentID)) : undefined
            if (line) p.prompt.text = `${p.prompt.text}\n\n${line}`
            return
          }
          const typed = parseTypedConfirmation(p.prompt?.text)
          if (!typed) {
            // LLD 16 §7.8: what its Port owes this thread and that starts no turn (the digest, a held work order) is given at
            // the thread's own next prompt, after the user's words, as on Claude Code and Codex. It becomes part of that
            // message, so every later request repeats it and nothing already in the context changes.
            const rec = await store.getAgent(p.sessionID)
            const owed = rec ? (await client.pending({ agentID: rec.agentID }) ?? []).filter((d) => d.kind === "system" && !d.subspace_id && d.wake === false && d.ref?.startsWith(PORT_NOTICE_REF) === true) : []
            const parts: string[] = []
            for (const d of owed) await claimAndDeliver(client, d, "opencode.steer", async (text) => { parts.push(text) }, log)
            // LLD 17: when a task arrives, the rules and skill sections whose words the prompt says, after the user's words.
            if (library && rec) { const lines = await library.prompt(p.sessionID, rec.agentID, p.prompt.text).catch(() => ""); if (lines) parts.push(lines) }
            if (parts.length) p.prompt.text = [p.prompt.text, ...parts].join(String.fromCharCode(10, 10))
            return
          }
          const rec = await store.getAgent(p.sessionID)
          const result = rec ? await client.typedAnswer(rec.agentID, typed.code, typed.decision) : { status: "unknown_code" }
          p.prompt.text = `[MASP] Your user answered a MASP confirmation by typing a code. ${typedOutcome(result)} No reply is needed beyond acknowledging it in one line.`
        }))
      } catch (e) { log.debug("no session prompt hook on this OpenCode", e) }
    }
    if (options.roster.enabled && typeof host.session.hook === "function") {
      const roster = new RosterClient({ base: options.server, timeoutMs: options.requestTimeoutMs, log, cacheMs: 0, authHeaders })
      registrations.push(
        await host.session.hook("context", async (c) => {
          const rec = await store.getAgent(c.sessionID)
          if (!rec) return
          const primary = Object.keys(c.tools ?? {}).length > 0
          const pending = primary ? compacted.get(c.sessionID) : undefined
          if (pending) { compacted.delete(c.sessionID); await pending }
          // The block goes at the end of the context, never into the system prompt: the system prompt leads every request, so
          // any change in it voids the cache of the whole conversation. It is added to the user turn the session is on when it
          // is first rendered (and again after a compaction, which rebuilds the history anyway), and from then on the same text
          // is put on that same turn, so every request repeats the earlier ones byte for byte and only grows at the tail.
          const users = c.messages.filter((m) => m.role === "user")
          // Which user turn carries the table, and its text: kept with the Agent's record, so a plugin reload or an upgrade puts
          // the same bytes on the same turn.
          const saved = rec.meta?.contextAnchor as { turn: number; text: string } | undefined
          const anchor = primary && !pending ? saved : undefined
          let injected = false
          if (anchor && repeatAnchor(c.messages, anchor)) injected = true
          else if (primary && users.length > 0) {
            // LLD 17 §9.1: the start catalogue, before the block is built, so it already holds what the folders bring. The
            // context is new here (a first request, or the first after a compaction), so nothing handed over before is in it.
            await claimTools(c.sessionID)
            if (library) await library.start(c.sessionID, rec.agentID, await directoryOf(c.sessionID), true).catch((e) => { log.debug("start catalogue failed", e); return [] })
            const view = await roster.get({ agentID: rec.agentID, force: true })
            const part = buildSystemPart(c, rec.agentID, view, { maxLines: options.roster.maxLines }).part
            if (part) {
              appendText(users[users.length - 1]!, part.text)
              injected = true
              if (view?.active.some((e) => e.agent_id === rec.agentID)) {
                // The text repeated afterwards is exactly the text sent, recovery digest included: the model keeps the digest
                // for the rest of this context, as on Claude Code and Codex, and every later request repeats this one byte for byte.
                await store.setAgent(c.sessionID, { ...rec, meta: { ...rec.meta, contextAnchor: { turn: users.length, text: part.text } } })
              }
            }
          }
          const n = userTurns(c.messages)
          if (injected && n > (turns.get(c.sessionID) ?? 0)) {
            turns.set(c.sessionID, n)
            void activity.report(c.sessionID, undefined, { force: true, prompt: true }).catch(() => {})
          }
        }),
      )
      // OpenCode builds its compaction request, and a `session.generate` request, without the context hook (observed on the real
      // host, 2026-11-19): the conversation is identical but for this block, so the provider's cache missed from the first user
      // turn on and the whole conversation was written again (670k tokens in one compaction). The same text on the same turn
      // keeps those requests byte-identical to the conversation's. Nothing new is rendered here and nothing is stored.
      const repeat = async (c: SessionContextLike) => {
        const saved = (await store.getAgent(c.sessionID))?.meta?.contextAnchor as { turn: number; text: string } | undefined
        if (saved) repeatAnchor(c.messages, saved)
      }
      for (const kind of ["compaction", "generate"] as const) {
        try { registrations.push(await host.session.hook(kind, repeat)) } catch (e) { log.debug(`no session ${kind} hook on this OpenCode`, e) }
      }
    } else if (options.roster.enabled) log.warn("this OpenCode has no session.hook; the active table is not injected (OpenCode 2.2.0+ needed)")

    // 5. Box 2, D7: the discovery tools in process; the calling session is the agent (LLD 05 §7.2).
    if (options.tools.enabled && host.tool) {
      const tools = discoveryTools({ client, store, log, host })
      registrations.push(await host.tool.transform((editor) => registerTools(editor, tools)))
      // Sessions open before this (re)load keep their assembled tool set until it is rebuilt.
      if (host.tool.reload) await host.tool.reload().catch((e) => log.debug("tool.reload failed; open sessions get the tools on their next rebuild", e))
      if (host.rpc) {
        try {
          registrations.push(await host.rpc.register(RPC_DEFINITION, rpcHandlers(tools)))
        } catch (e) {
          log.debug("rpc.register unavailable; tools reachable from the model only", e)
        }
      }
    } else if (options.tools.enabled) log.warn("this OpenCode has no tool.transform; masp tools are not available in process (OpenCode 2.2.0+ needed)")

    // 6. Box 6 Part 1, D8: dispatches for this plugin's sessions, long-polled and delivered through
    //    session.synthetic (LLD 06 §7). Sessions another plugin instance registered are left to it.
    let poller: DispatchPoller | undefined
    const deliveryLifetime = new AbortController()
    if (options.dispatch.enabled) {
      const delivery = {
        host, client, statuses, budget: new WakeBudget(), coalescer: new Coalescer(options.dispatch.coalesceMs), findSession: (id: string) => store.findSession(id), log,
        acceptsSession: (session: SessionInfo) => filter.acceptsLive(session),
        signal: deliveryLifetime.signal,
        onRoomTurn: (sessionID: string) => { roomTurns.add(sessionID) },
      }
      poller = new DispatchPoller({
        client, log, platform: "opencode", waitS: options.dispatch.pollWaitS,
        deliver: makeDeliverer(delivery),
        deliverBatch: makeBatchDeliverer(delivery),
      })
      poller.start()
    }

    log.info(`ready; server=${options.server} location=${host.location.directory}`)
    return () => {
      deliveryLifetime.abort()
      steps.stop()
      idle?.stop()
      watcher.stop()
      void usage?.stop()
      queue.stop()
      void poller?.stop()
      for (const r of registrations) void r.dispose().catch(() => {})
    }
  },
}

export default plugin
