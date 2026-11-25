import { createHash } from "node:crypto"
import { expect, it } from "vitest"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import Database from "better-sqlite3"
import { cleanupHome, fixtureHome, relayState } from "../helpers/universal.js"
import { freePort, installCredentials, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { RelayClaude, relayProxy } from "./relay-fixture.js"

it("I39: stable stdio survives outages, binds callers, joins with no prompt, forwards secret prompts, cancels and never replays uncertain operations", async () => {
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
    // for every MASP call, in every mode; with `permissions: ask` only a tool with a MASP form (secrets, LLD 14 §4.8) is allowed
    // and every other tool, joining included, gets the bound input and no decision.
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
    const confirmed = await decide("masp_secret_take", { subspace_id: "sub_x", name: "y" }, "auto")
    expect(confirmed.permissionDecision).toBe("allow")
    expect(confirmed.updatedInput).toHaveProperty("agent_token")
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
    const prompted = async (session: string, name: string, input: Record<string, unknown>, decision: "accept" | "decline", parent?: string) => {
      const index = host.prompts.length
      let settled = false
      const result = host.call(session, name, input, parent ? { parent } : {}).finally(() => { settled = true })
      void result.catch(() => {})
      await waitFor(async () => host.prompts.length > index, 10_000, "forwarded native elicitation")
      expect(settled).toBe(false)
      host.prompts[index]!.answer(decision === "accept" ? { action: "accept", content: { decision: "Allow" } } : { action: "decline" })
      return result
    }
    // LLD 14 §3, §4.8: opening and joining run at once with no prompt; secrets are the prompted actions.
    const opened = host.prompts.length
    const room = await host.call(a, "masp_subspace_open", { purpose: "I39 relay", members: [whoB.agent_id, whoChild.agent_id] })
    expect(typeof room.subspace_id).toBe("string")
    expect(host.prompts).toHaveLength(opened)
    expect(await host.call(b, "masp_subspace_accept", { subspace_id: room.subspace_id })).toMatchObject({ relation: "member" })
    expect(host.prompts).toHaveLength(opened)
    expect((await prompted(b, "masp_secret_put", { subspace_id: room.subspace_id, name: "denied", value: "I39-denied-value", for: "*" }, "decline")).name).toBeUndefined()
    const busyIndex = host.prompts.length
    const held = host.call(a, "masp_secret_put", { subspace_id: room.subspace_id, name: "held", value: "I39-held-value", for: "*" })
    await waitFor(async () => host.prompts.length > busyIndex, 10_000, "held native prompt")
    expect(await host.call(b, "masp_whoami")).toMatchObject({ error: "RELAY_BUSY" })
    host.prompts[busyIndex]!.answer({ action: "decline" })
    await held
    expect(await host.call(child, "masp_subspace_say", { subspace_id: room.subspace_id, text: "not joined" }, { parent: a })).toHaveProperty("error")
    const promptCount = host.prompts.length
    expect(await host.call(child, "masp_subspace_accept", { subspace_id: room.subspace_id }, { parent: a })).toMatchObject({ relation: "member" })
    expect(await host.call(child, "masp_subspace_say", { subspace_id: room.subspace_id, text: "free" }, { parent: a })).toHaveProperty("message_id")
    expect(await host.call(b, "masp_subspace_say", { subspace_id: room.subspace_id, text: "free too" })).toHaveProperty("message_id")
    expect(host.prompts).toHaveLength(promptCount)

    const cancellation = new AbortController()
    const cancelIndex = host.prompts.length
    const cancelled = host.call(b, "masp_secret_put", { subspace_id: room.subspace_id, name: "cancelled", value: "I39-cancelled-value", for: "*" }, { signal: cancellation.signal }).catch(() => ({ cancelled: true }))
    await waitFor(async () => host.prompts.length > cancelIndex, 10_000, "cancel prompt")
    cancellation.abort()
    await cancelled
    await waitFor(async () => host.prompts[cancelIndex]!.cancelled, 10_000, "native cancellation forwarded")
    await waitFor(async () => relayState(home) === "ready", 15_000, "relay ready after cancellation")

    await server.stop(); server = undefined
    expect((await host.client.listTools()).tools).toHaveLength(22)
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

    await prompted(a, "masp_secret_put", { subspace_id: room.subspace_id, name: "once", value: "I39-synthetic-secret", for: whoChild.agent_id }, "accept")
    proxy.controls.drop = "masp_secret_take"
    expect(await prompted(child, "masp_secret_take", { subspace_id: room.subspace_id, name: "once" }, "accept", a)).toMatchObject({ error: "OUTCOME_UNKNOWN" })
    await waitFor(async () => relayState(home) === "ready", 15_000, "reconnect after consumed secret")
    expect(proxy.calls.filter(name => name === "masp_secret_take")).toHaveLength(1)
    expect(host.log).not.toContain("I39-synthetic-secret")
    const db = new Database(join(home, ".masp/masp.db"), { readonly: true })
    try {
      // Room text is sealed at rest (LLD 09 §15); its ledger hash proves exactly one commit.
      expect(db.prepare("SELECT count(*) n FROM event WHERE type = 'subspace.message' AND json_extract(payload, '$.text_hash') = ?").get("sha256:" + createHash("sha256").update("commit before disconnect").digest("hex"))).toEqual({ n: 1 })
      expect(db.prepare("SELECT count(*) n FROM subspace_message WHERE text = ?").get("commit before disconnect")).toEqual({ n: 0 })
      expect(db.prepare("SELECT taken_at FROM subspace_secret WHERE name = 'once'").get()).toMatchObject({ taken_at: expect.any(Number) })
      expect(db.prepare("SELECT count(*) n FROM subspace WHERE purpose = 'I39 cancelled'").get()).toEqual({ n: 0 })
      expect(db.prepare("SELECT count(*) n FROM subspace WHERE purpose = 'I39 denied'").get()).toEqual({ n: 0 })
      expect(db.prepare("SELECT count(*) n FROM subspace_secret WHERE name IN ('denied', 'held', 'cancelled')").get()).toEqual({ n: 0 })
    } finally { db.close() }
  } finally {
    await host.close()
    await proxy.close()
    await server?.stop()
    await cleanupHome(home, env)
  }
}, 180_000)
