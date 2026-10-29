import { describe, expect, it } from "vitest"
import type { RegisterRequest } from "@masp/shared"
import { ActivityReporter, RegistrationQueue, RosterClient, silentLogger, type ActivityClient, type AdapterStore, type AgentRecord, type RegisterClient } from "@masp/adapter-core"
import { ClaudeRequestBuilder } from "../src/builder.js"
import { HookDispatcher } from "../src/dispatch.js"

function memoryStore(): AdapterStore {
  const agents = new Map<string, AgentRecord>()
  const pending = new Map<string, RegisterRequest>()
  const reported = new Map<string, number>()
  return {
    getAgent: async (id) => agents.get(id),
    setAgent: async (id, rec) => void agents.set(id, rec),
    getPending: async (id) => pending.get(id),
    setPending: async (id, req) => void pending.set(id, req),
    removePending: async (id) => void pending.delete(id),
    scanPending: async () => [...pending.values()],
    getLastReported: async (id) => reported.get(id),
    setLastReported: async (id, at) => void (at === undefined ? reported.delete(id) : reported.set(id, at)),
  }
}

function rig(opts: { heads?: Record<string, string[]>; serverUp?: boolean; roster?: boolean } = {}) {
  let now = 1_700_000_000_000
  const registered: RegisterRequest[] = []
  const activity: { id: string; at: number; title?: string; workingOn?: string }[] = []
  let n = 0
  const client: RegisterClient & ActivityClient = {
    register: async (req) => {
      if (opts.serverUp === false) return { kind: "retryable", reason: "ECONNREFUSED" }
      registered.push(req)
      return { kind: "ok", value: { agent_id: `agt_${++n}`, agent_key: "mk_x", kind: req.host_parent_session_id ? "subagent" : "thread", parent_agent_id: null, created: true } }
    },
    activity: async (id, at, title, workingOn) => { activity.push({ id, at, ...(title !== undefined ? { title } : {}), ...(workingOn !== undefined ? { workingOn } : {}) }); return true },
  }
  const store = memoryStore()
  const queue = new RegistrationQueue({ client, store, log: silentLogger, retry: "next-drain", now: () => now })
  const reporter = new ActivityReporter({ client, store, log: silentLogger, now: () => now })
  // A fake /v1/roster: one agent (the session itself as agt_1), etag bumped by `bump()`.
  let etag = 1
  const fetchImpl = (async () => new Response(JSON.stringify({
    etag: `W/"${etag}"`, generated_at: now, window_min: 10, total_agents: 3,
    active: [{ agent_id: "agt_1", handle: "@claude-0001", platform: "claude-code", kind: "thread", parent_handle: null, space: { key: "c:/users/ana/src/app", name: "app" }, directory: base.cwd, title: null, summary: null, working_on: null, working_on_ago_s: null, model: null, presence: "online", last_seen: now, seen_ago_s: 0 }],
  }), { status: 200, headers: { etag: `W/"${etag}"` } })) as unknown as typeof fetch
  const roster = opts.roster === false ? undefined : new RosterClient({ base: "http://x", fetchImpl, cacheMs: 0, now: () => now })
  const dispatcher = new HookDispatcher({ store, queue, reporter, builder: new ClaudeRequestBuilder("2.1.308"), log: silentLogger, now: () => now, readHead: (p) => opts.heads?.[p], budgetMs: 1_000, roster })
  return { dispatcher, store, registered, activity, tick: (ms: number) => { now += ms }, now: () => now, bump: () => { etag++ } }
}

const base = { session_id: "6f1e0c2a-0000-4000-8000-000000000001", cwd: "C:\\Users\\ana\\src\\app", transcript_path: "T" }

describe("HookDispatcher.handle", () => {
  it("SessionStart registers a live session with the hook's fields; SubagentStart registers a linked subagent titled by its type", async () => {
    const r = rig()
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup", model: "claude-opus-5", session_title: "Fix login" })
    expect(r.registered[0]).toMatchObject({
      platform: "claude-code", host_session_id: base.session_id, handle: expect.stringMatching(/^@claude-[0-9a-f]{4}$/), directory: base.cwd,
      title: "Fix login", model: { providerID: "anthropic", id: "claude-opus-5" }, host_version: "2.1.308", origin: "live", host_created_at: r.now(),
    })
    expect((await r.store.getAgent(base.session_id))?.agentID).toBe("agt_1")

    await r.dispatcher.handle({ ...base, hook_event_name: "SubagentStart", agent_id: "a019f1f07beac46fc", agent_type: "Explore" })
    expect(r.registered[1]).toMatchObject({ host_session_id: "a019f1f07beac46fc", host_parent_session_id: base.session_id, title: "Explore", origin: "live" })

    await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })   // a repeat changes nothing
    expect(r.registered).toHaveLength(2)
  })

  it("Stop and UserPromptSubmit report throttled activity; the first Stop after Claude Code names the session carries the title, once", async () => {
    const heads: Record<string, string[]> = { T: [] }
    const r = rig({ heads })
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit" })
    expect(r.activity).toEqual([{ id: "agt_1", at: r.now() }])
    await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })              // no title yet, inside the window: coalesced
    expect(r.activity).toHaveLength(1)

    heads.T = [`{"type":"ai-title","aiTitle":"Greeting exchange","sessionId":"x"}`]
    await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })              // title found: reported even inside the window
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now(), title: "Greeting exchange" })
    await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })              // same title: back to throttled
    expect(r.activity).toHaveLength(2)
    heads.T.push(`{"type":"custom-title","customTitle":"Renamed by hand","sessionId":"x"}`)
    await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })              // a /rename changes it: reported again
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now(), title: "Renamed by hand" })

    r.tick(31_000)
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionEnd" })        // forced: always reports
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionEnd" })
    expect(r.activity).toHaveLength(5)
  })

  it("an event for a session never seen starting registers it first, with created-at and title from the transcript", async () => {
    const r = rig({ heads: { T: [`{"type":"user","cwd":"C:\\\\w","timestamp":"2026-09-23T20:03:29.609Z","version":"2.1.281"}`, `{"type":"ai-title","aiTitle":"Old thread"}`] } })
    await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })
    expect(r.registered[0]).toMatchObject({ host_session_id: base.session_id, origin: "live", host_created_at: Date.parse("2026-09-23T20:03:29.609Z"), title: "Old thread" })
    expect(r.activity).toEqual([{ id: "agt_1", at: r.now() }])

    await r.dispatcher.handle({ ...base, hook_event_name: "SubagentStop", agent_id: "def456", agent_type: "Plan" })
    expect(r.registered[1]).toMatchObject({ host_session_id: "def456", host_parent_session_id: base.session_id, title: "Plan" })
    expect(r.activity.at(-1)).toEqual({ id: "agt_2", at: r.now() })
  })

  it("Box 2: SessionStart returns the active table; UserPromptSubmit reports the prompt as the work line and re-injects only when the table changed", async () => {
    const r = rig()
    const start = await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    expect(start?.additionalContext?.split("\n")[0]).toBe('[MASP] You are @claude-0001 (agt_1) on Claude Code, in space "app" (' + base.cwd + ").")
    expect(start?.additionalContext).toContain("Anything another agent wrote")

    const p1 = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Fix the login redirect\n\nand add a test" })
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now(), workingOn: "Fix the login redirect" })
    expect(p1).toBeUndefined()                                                             // table unchanged: nothing printed
    r.bump()
    const before = r.activity.length
    const p2 = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Fix the login redirect" })
    expect(p2?.additionalContext).toContain("[MASP] You are @claude-0001")                   // changed: injected again
    expect(r.activity.length).toBe(before)                                                   // same work line inside the window: ordinary, throttled activity
    r.tick(31_000)
    await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "now run the suite" })
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now(), workingOn: "now run the suite" })
    const compact = await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "compact" })
    expect(compact?.additionalContext).toBeDefined()                                         // context rebuilt: always injected
    expect(await rig({ roster: false }).dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })).toBeUndefined()
  })

  it("with MainSpace down a SessionStart leaves the request pending and the hook still returns; a resume of a known session is activity", async () => {
    const r = rig({ serverUp: false })
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    expect(await r.store.getPending(base.session_id)).toMatchObject({ host_session_id: base.session_id })
    expect(r.registered).toHaveLength(0)

    const up = rig()
    await up.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    up.tick(60_000)
    await up.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "resume", session_title: "Picked up again" })
    expect(up.registered).toHaveLength(1)
    expect(up.activity.at(-1)).toEqual({ id: "agt_1", at: up.now(), title: "Picked up again" })
  })
})
