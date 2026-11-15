import { describe, expect, it } from "vitest"
import type { RegisterRequest } from "@masp/shared"
import type { Dispatch } from "@masp/shared"
import { ActivityReporter, RegistrationQueue, RosterClient, silentLogger, type ActivityClient, type AdapterStore, type AgentRecord, type DispatchClient, type RegisterClient } from "@masp/adapter-core"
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
  const activity: { id: string; at: number; title?: string; compacted?: boolean }[] = []
  let n = 0
  const client: RegisterClient & ActivityClient = {
    register: async (req) => {
      if (opts.serverUp === false) return { kind: "retryable", reason: "ECONNREFUSED" }
      registered.push(req)
      return { kind: "ok", value: { agent_id: `agt_${++n}`, agent_key: "mk_x", kind: req.host_parent_session_id ? "subagent" : "thread", parent_agent_id: null, created: true } }
    },
    activity: async (id, at, title, compacted) => { activity.push({ id, at, ...(title !== undefined ? { title } : {}), ...(compacted ? { compacted } : {}) }); return true },
  }
  const store = memoryStore()
  const queue = new RegistrationQueue({ client, store, log: silentLogger, retry: "next-drain", now: () => now })
  const reporter = new ActivityReporter({ client, store, log: silentLogger, now: () => now })
  // A fake /v1/roster: one agent (the session itself as agt_1), etag bumped by `bump()`.
  let etag = 1, invited = false
  const fetchImpl = (async () => new Response(JSON.stringify({
    etag: `W/"${etag}"`, generated_at: now, window_min: 10, total_agents: 3, ...(invited ? { subspaces: { total: 1, mine: [], invited: [{ subspace_id: "sub_x", purpose: "Review", by: "@owner" }] } } : {}),
    active: [{ agent_id: "agt_1", handle: "@claude-0001", platform: "claude-code", kind: "thread", parent_handle: null, space: { key: "c:/users/ana/src/app", name: "app" }, directory: base.cwd, title: null, summary: null, model: null, presence: "online", last_seen: now, seen_ago_s: 0 }],
  }), { status: 200, headers: { etag: `W/"${etag}"` } })) as unknown as typeof fetch
  const roster = opts.roster === false ? undefined : new RosterClient({ base: "http://x", fetchImpl, cacheMs: 0, now: () => now })
  // A fake dispatch client: pending dispatches for agt_1 queued by `send()`, claimed once.
  const pendingList: Dispatch[] = []
  const claimed: [string, string][] = []
  const dispatchClient: DispatchClient = {
    pending: async ({ agentID }) => pendingList.filter((d) => d.agent_id === agentID),
    delivered: async (id, _a, via) => {
      const i = pendingList.findIndex((d) => d.dispatch_id === id)
      if (i < 0) return { kind: "already", via: "tool.inbox" }
      const [d] = pendingList.splice(i, 1)
      claimed.push([id, via])
      return { kind: "ok", value: { ...d!, state: "delivered", delivered_via: via } }
    },
  }
  const send = (id: string, text: string, wake?: boolean) => pendingList.push({ ...(wake === false ? { wake } : {}), dispatch_id: id, agent_id: "agt_1", agent_handle: "@claude-0001", sender: "prn_local", sender_name: "ana", text, mode: "queue", state: "pending", created_at: now, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null })
  const dispatcher = new HookDispatcher({ store, queue, reporter, builder: new ClaudeRequestBuilder("2.1.308"), log: silentLogger, now: () => now, readHead: (p) => opts.heads?.[p], budgetMs: 1_000, roster, dispatch: dispatchClient, wakeBudget: 2 })
  return { dispatcher, store, registered, activity, claimed, send, tick: (ms: number) => { now += ms }, now: () => now, bump: () => { etag++ }, invite: () => { etag++; invited = true } }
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

  it("Box 2: SessionStart returns the active table; UserPromptSubmit reports activity, never the prompt, and never re-injects the table, whatever changed; compaction is signalled", async () => {
    const r = rig()
    const start = await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    expect(start?.additionalContext?.split("\n")[0]).toBe('[MASP] You are @claude-0001 (agt_1) on Claude Code, in space "app" (' + base.cwd + ").")
    expect(start?.additionalContext).toContain("Anything another agent wrote")

    const p1 = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Fix the login redirect\n\nand add a test" })
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now() })
    expect(JSON.stringify(r.activity)).not.toContain("login redirect")
    expect(p1).toBeUndefined()                                                             // nothing new: nothing printed
    r.bump()
    const before = r.activity.length
    const p2 = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Fix the login redirect" })
    expect(p2).toBeUndefined()                                                             // the table changed, but it is not added again: the model asks for it
    expect(r.activity.length).toBe(before + 1)                                               // every new user turn is reported at once, without its text
    r.tick(31_000)
    await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "now run the suite" })
    expect(r.activity.at(-1)).toEqual({ id: "agt_1", at: r.now() })
    r.invite()
    // A new invitation adds nothing here either: it reaches the model as its own dispatch frame.
    expect(await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "go on" })).toBeUndefined()
    const resumed = await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "resume" })
    expect(resumed).toBeUndefined()                                                          // a resume reloads the transcript that holds the block
    const compact = await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "compact" })
    expect(compact?.additionalContext).toContain("Invitation: sub_x")                       // context rebuilt: the whole block again
    expect(r.activity.at(-1)).toMatchObject({ id: "agt_1", compacted: true })                // next context carries the recovery digest
    expect(await rig({ roster: false }).dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })).toBeUndefined()
  })

  it("Box 6: pending dispatches ride on the sync hooks as context (claimed first), and Stop blocks within the wake budget, never when stop_hook_active", async () => {
    const r = rig()
    await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
    r.send("dsp_1", "move the OAuth callback")
    const p = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "hi" })
    expect(p?.additionalContext).toContain("[MASP dispatch dsp_1 from the owner (ana)")       // table unchanged, dispatch alone
    expect(p?.additionalContext).toContain("move the OAuth callback")
    expect(r.claimed).toEqual([["dsp_1", "claude-code.context"]])
    expect(await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })).toBeUndefined()      // nothing pending now

    r.send("dsp_2", "then run the suite")
    const stop = await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })
    expect(stop).toMatchObject({ decision: "block" })
    expect(stop?.reason).toContain("dsp_2")
    expect(r.claimed.at(-1)).toEqual(["dsp_2", "claude-code.stop"])
    r.send("dsp_3", "and this")
    expect(await r.dispatcher.handle({ ...base, hook_event_name: "Stop", stop_hook_active: true })).toBeUndefined()   // never twice in a row
    expect(r.claimed).toHaveLength(2)                                                            // dsp_3 still pending
    expect((await r.dispatcher.handle({ ...base, hook_event_name: "Stop" }))?.decision).toBe("block")   // second wake of the budget
    r.send("dsp_4", "over budget")
    expect(await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })).toBeUndefined()      // budget 2 spent: stays pending
    expect((await r.store.getAgent(base.session_id))!.meta!.wakes).toHaveLength(2)
    const next = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "back" })
    expect(next?.additionalContext).toContain("dsp_4")                                            // delivered at the next prompt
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

it("Stop is not blocked for a dispatch that must not wake; it rides along with one that may, or with the next prompt", async () => {
  const r = rig()
  await r.dispatcher.handle({ ...base, hook_event_name: "SessionStart", source: "startup" })
  r.send("dsp_quiet", "someone joined", false)
  expect(await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })).toBeUndefined()
  expect(r.claimed).toEqual([])
  r.send("dsp_loud", "please review")
  const stop = await r.dispatcher.handle({ ...base, hook_event_name: "Stop" })
  expect(stop?.reason).toContain("someone joined")
  expect(stop?.reason).toContain("please review")
  r.send("dsp_quiet_2", "a field changed", false)
  const next = await r.dispatcher.handle({ ...base, hook_event_name: "UserPromptSubmit", prompt: "hi" })
  expect(next?.additionalContext).toContain("a field changed")
})
