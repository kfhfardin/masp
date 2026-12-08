import { createHash } from "node:crypto"
import { expect, it } from "vitest"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import Database from "better-sqlite3"
import { cleanupHome, fixtureHome, relayState } from "../helpers/universal.js"
import { freePort, installCredentials, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { RelayClaude, relayProxy } from "./relay-fixture.js"

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

it("I39: stable stdio survives outages, binds callers, joins and shares secrets with no prompt, holds one call at a time, cancels and never replays uncertain operations", async () => {
  const { home, env } = fixtureHome()
  const port = await freePort()
  let server: RunningServer | undefined = await startServer({ port, dataDir: join(home, ".masp") })
  const proxy = await relayProxy(server.baseUrl)
  installCredentials(server.baseUrl, home, "claude-code")
  const authPath = join(home, ".masp/claude-code/auth.json")
  const auth = JSON.parse(readFileSync(authPath, "utf8")) as { server: string; token: string }
  writeFileSync(authPath, JSON.stringify({ ...auth, server: proxy.url }))
  const host = new RelayClaude(home, env, proxy.url)
  try {
    await host.start()
    await waitFor(async () => relayState(home) === "ready", 15_000, "relay ready")
    const a = await host.session(), b = await host.session(), child = await host.session(a)
    // LLD 14 §4.2: with standing permission (the default for a local MainSpace) the hook answers allow with the bound input
    // for every MASP call, in every mode; with `permissions: ask` only masp_approval_status, which can still resume a form left
    // from before LLD 14 §4.9, is allowed, and every other tool, joining and the secret tools included, gets the bound input and
    // no decision.
    type Decision = { permissionDecision?: string; updatedInput?: Record<string, unknown> }
    const decide = async (tool: string, input: Record<string, unknown>, mode: string) => (await host.hook({ hook_event_name: "PreToolUse", session_id: a, tool_name: "mcp__masp__" + tool, tool_input: input, permission_mode: mode })).hookSpecificOutput as Decision
    for (const mode of ["auto", "default"]) {
      const joining = await decide("masp_subspace_accept", { subspace_id: "sub_x" }, mode)
      expect(joining.permissionDecision, mode).toBe("allow")
      expect(joining.updatedInput, mode).toHaveProperty("agent_token")
      const free = await decide("masp_subspace_say", { subspace_id: "sub_x", text: "y" }, mode)
      expect(free.permissionDecision, mode).toBe("allow")
      expect(free.updatedInput, mode).toHaveProperty("agent_token")
    }
    const metaPath = join(home, ".masp/claude-code/meta.json")
    let metaBefore: string | undefined
    try { metaBefore = readFileSync(metaPath, "utf8") } catch { metaBefore = undefined }
    writeFileSync(metaPath, JSON.stringify({ ...(metaBefore ? JSON.parse(metaBefore) as object : {}), permissions: "ask" }))
    const confirmed = await decide("masp_approval_status", {}, "auto")
    expect(confirmed.permissionDecision).toBe("allow")
    expect(confirmed.updatedInput).toHaveProperty("agent_token")
    const secretAsked = await decide("masp_secret_take", { subspace_id: "sub_x", name: "y" }, "auto")
    expect(secretAsked).not.toHaveProperty("permissionDecision")
    expect(secretAsked.updatedInput).toHaveProperty("agent_token")
    const joinAsked = await decide("masp_subspace_accept", { subspace_id: "sub_x" }, "auto")
    expect(joinAsked).not.toHaveProperty("permissionDecision")
    expect(joinAsked.updatedInput).toHaveProperty("agent_token")
    const asked = await decide("masp_subspace_say", { subspace_id: "sub_x", text: "y" }, "auto")
    expect(asked).not.toHaveProperty("permissionDecision")
    expect(asked.updatedInput).toHaveProperty("agent_token")
    if (metaBefore === undefined) writeFileSync(metaPath, "{}"); else writeFileSync(metaPath, metaBefore)

    const whoA = await host.call(a, "masp_whoami"), whoB = await host.call(b, "masp_whoami")
    const whoChild = await host.call(child, "masp_whoami", { agent_id: whoA.agent_id }, { parent: a })
    expect(whoChild.agent_id).not.toBe(whoA.agent_id)
    expect(whoB.agent_id).not.toBe(whoA.agent_id)
    // LLD 14 §3, §4.8, §4.9: opening, joining and secrets run at once; no call puts a form to the human.
    const room = await host.call(a, "masp_subspace_open", { purpose: "I39 relay", members: [whoB.agent_id, whoChild.agent_id] })
    expect(typeof room.subspace_id).toBe("string")
    expect(await host.call(b, "masp_subspace_accept", { subspace_id: room.subspace_id })).toMatchObject({ relation: "member" })
    const shared = await host.call(b, "masp_secret_put", { subspace_id: room.subspace_id, name: "shared", value: "I39-shared-value", for: "*" })
    expect(shared).toMatchObject({ name: "shared" })
    expect(JSON.stringify(shared)).not.toContain("I39-shared-value")
    // One call at a time: a read waiting in turn (LLD 12 §9.4) holds the relay until another member speaks.
    const root = `/v1/subspaces/${room.subspace_id}`
    await host.call(a, "masp_subspace_read", { subspace_id: room.subspace_id })
    const held = host.call(a, "masp_subspace_read", { subspace_id: room.subspace_id, wait_s: 30 })
    void held.catch(() => {})
    await sleep(3_000)                                                             // the held call's own hook has bound it and it is sent
    await waitFor(async () => JSON.stringify(await host.client.callTool({ name: "masp_agents", arguments: {} })).includes("RELAY_BUSY"), 10_000, "held call in flight")
    expect(await host.call(b, "masp_whoami")).toMatchObject({ error: "RELAY_BUSY" })
    await ok(server.baseUrl, root + "/messages", { agent_id: whoB.agent_id, text: "I39 arrival" })
    expect(((await held).messages as { text: string }[]).map(m => m.text)).toEqual(["I39 arrival"])
    expect(await host.call(child, "masp_subspace_say", { subspace_id: room.subspace_id, text: "not joined" }, { parent: a })).toHaveProperty("error")
    expect(await host.call(child, "masp_subspace_accept", { subspace_id: room.subspace_id }, { parent: a })).toMatchObject({ relation: "member" })
    expect(await host.call(child, "masp_subspace_say", { subspace_id: room.subspace_id, text: "free" }, { parent: a })).toHaveProperty("message_id")
    expect(await host.call(b, "masp_subspace_say", { subspace_id: room.subspace_id, text: "free too" })).toHaveProperty("message_id")
    expect(host.prompts).toHaveLength(0)

    // The host cancels the call in flight: the relay ends it at once and is free again for the next call.
    await host.call(a, "masp_subspace_read", { subspace_id: room.subspace_id })
    const cancellation = new AbortController()
    const cancelled = host.call(a, "masp_subspace_read", { subspace_id: room.subspace_id, wait_s: 30 }, { signal: cancellation.signal }).catch(() => ({ cancelled: true }))
    await sleep(3_000)
    await waitFor(async () => JSON.stringify(await host.client.callTool({ name: "masp_agents", arguments: {} })).includes("RELAY_BUSY"), 10_000, "call in flight before cancellation")
    cancellation.abort()
    expect(await cancelled).toEqual({ cancelled: true })
    // A cancelled call is not a lost connection: the relay stays ready and the very next call succeeds with no wait.
    expect(relayState(home)).toBe("ready")
    expect((await host.call(b, "masp_whoami")).error).toBeFalsy()
    expect((await host.call(b, "masp_whoami")).error).toBeFalsy()

    await server.stop(); server = undefined
    expect((await host.client.listTools()).tools).toHaveLength(25)
    await waitFor(async () => relayState(home) !== "ready", 10_000, "backend outage detected")
    const unavailable = await host.client.callTool({ name: "masp_agents", arguments: {} })
    expect(JSON.stringify(unavailable)).toContain("MAINSPACE_UNAVAILABLE")
    server = await startServer({ port, dataDir: join(home, ".masp") })
    await waitFor(async () => relayState(home) === "ready", 35_000, "automatic backend reconnect")
    expect(await host.call(a, "masp_whoami")).toMatchObject({ agent_id: whoA.agent_id })

    proxy.controls.stale = true
    expect(await host.call(a, "masp_whoami")).toMatchObject({ error: "OUTCOME_UNKNOWN" })
    await waitFor(async () => relayState(home) === "ready", 15_000, "stale session reinitialized")
    const beforeSay = proxy.calls.filter(name => name === "masp_subspace_say").length
    proxy.controls.drop = "masp_subspace_say"
    expect(await host.call(a, "masp_subspace_say", { subspace_id: room.subspace_id, text: "commit before disconnect", idempotency_key: "I39-say" })).toMatchObject({ error: "OUTCOME_UNKNOWN" })
    await waitFor(async () => relayState(home) === "ready", 15_000, "reconnect after lost write response")
    expect(proxy.calls.filter(name => name === "masp_subspace_say")).toHaveLength(beforeSay + 1)

    expect(await host.call(a, "masp_secret_put", { subspace_id: room.subspace_id, name: "once", value: "I39-synthetic-secret", for: whoChild.agent_id })).toMatchObject({ name: "once" })
    proxy.controls.drop = "masp_secret_take"
    expect(await host.call(child, "masp_secret_take", { subspace_id: room.subspace_id, name: "once" }, { parent: a })).toMatchObject({ error: "OUTCOME_UNKNOWN" })
    await waitFor(async () => relayState(home) === "ready", 15_000, "reconnect after consumed secret")
    expect(proxy.calls.filter(name => name === "masp_secret_take")).toHaveLength(1)
    expect(host.log).not.toContain("I39-synthetic-secret")
    expect(host.log).not.toContain("I39-shared-value")
    expect(host.prompts).toHaveLength(0)
    const db = new Database(join(home, ".masp/masp.db"), { readonly: true })
    try {
      // Room text is sealed at rest (LLD 09 §15); its ledger hash proves exactly one commit.
      expect(db.prepare("SELECT count(*) n FROM event WHERE type = 'subspace.message' AND json_extract(payload, '$.text_hash') = ?").get("sha256:" + createHash("sha256").update("commit before disconnect").digest("hex"))).toEqual({ n: 1 })
      expect(db.prepare("SELECT count(*) n FROM subspace_message WHERE text = ?").get("commit before disconnect")).toEqual({ n: 0 })
      expect(db.prepare("SELECT taken_at FROM subspace_secret WHERE name = 'once'").get()).toMatchObject({ taken_at: expect.any(Number) })
      expect(db.prepare("SELECT count(*) n FROM subspace_secret WHERE name = 'shared'").get()).toEqual({ n: 1 })
      expect(db.prepare("SELECT count(*) n FROM action_approval").get()).toEqual({ n: 0 })
      expect(readFileSync(join(home, ".masp/masp.db")).includes(Buffer.from("I39-shared-value"))).toBe(false)
    } finally { db.close() }
  } finally {
    await host.close()
    await proxy.close()
    await server?.stop()
    await cleanupHome(home, env)
  }
}, 180_000)
