import { expect, it } from "vitest"
import { join } from "node:path"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import Database from "better-sqlite3"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { authHeaders, mcpTransport, registrationHeaders, registerBody, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { prepareLegacy } from "../helpers/approval-outcome.js"

it("I33: joining and secrets run at once with no approval; a secret is taken once; a legacy secret approval is decided only by its own session; free conversation and encrypted once-only results", async () => {
  const server = await startServer()
  const base = server.baseUrl
  const call = async (path: string, headers: Record<string, string>, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> }
  }
  const register = async (name: string) => {
    const r = await call("/v1/agents", registrationHeaders(base), registerBody({ host_session_id: name, handle: "@" + name }))
    expect(r.status).toBe(201)
    return String(r.body.agent_id)
  }
  const act = (actor: string, path: string, body?: Record<string, unknown>, method?: string) => call(path, authHeaders(base, actor), body === undefined ? undefined : { ...body, agent_id: actor }, method)
  const decide = (actor: string, id: unknown, decision = "approve_once") => act(actor, `/v1/approvals/${id}/decision`, { decision })
  const finish = async (actor: string, proposal: Record<string, unknown>) => {
    expect(proposal.status).toBe("approval_required")
    expect((await decide(actor, proposal.approval_id)).body.status).toBe("executed")
    return (await act(actor, `/v1/approvals/${proposal.approval_id}`)).body.result as Record<string, unknown>
  }
  try {
    const a = await register("consent-owner"), b = await register("consent-member"), c = await register("consent-other")
    const payload = { purpose: "Consent integration", members: [b, c], idempotency_key: "create" }
    expect((await call("/v1/subspaces", { "content-type": "application/json" }, { ...payload, agent_id: a })).status).toBe(401)
    // LLD 14 §3: opening needs no form; the creator is a member with consent basis `creator`. A retried open is the same room.
    const opened = await act(a, "/v1/subspaces", payload)
    expect(opened.status).toBe(200)
    expect(opened.body.subspace_id).toMatch(/^sub_/)
    expect((await act(a, "/v1/subspaces", payload)).body.subspace_id).toBe(opened.body.subspace_id)
    expect((await call("/v1/subspaces?scope=all", {})).body.subspaces).toHaveLength(1)
    expect((await act(a, "/v1/approvals/pending")).body.status).toBe("no_pending_approval")
    const root = "/v1/subspaces/" + opened.body.subspace_id
    expect((await act(b, root + "?agent_id=" + b)).status).toBe(403)
    // LLD 14 §4.8: joining runs at once for the invited Agent, with no approval, form or code (consent basis `standing`).
    const joined = await act(b, root + "/invitations/answer", { answer: "accept" })
    expect(joined.status).toBe(200)
    expect(joined.body).toMatchObject({ subspace_id: opened.body.subspace_id, relation: "member" })
    expect(joined.body).not.toHaveProperty("approval_id")
    expect((await act(b, "/v1/approvals/pending")).body.status).toBe("no_pending_approval")
    const consentDB = new Database(join(server.dataDir, "masp.db"), { readonly: true })
    try { expect(consentDB.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(opened.body.subspace_id, b)).toEqual({ basis: "standing" }) } finally { consentDB.close() }
    expect((await act(b, root + "/invitations/answer", { answer: "accept" })).body).toMatchObject({ relation: "member" })
    // LLD 14 §4.9: a secret runs at once too, with no approval, form or code.
    const room = String(opened.body.subspace_id)
    const direct = await act(a, root + "/secrets", { name: "i33_direct", value: "synthetic-I33-direct", for: b })
    expect(direct.status).toBe(200)
    expect(direct.body).toMatchObject({ name: "i33_direct", for: b })
    expect(direct.body).not.toHaveProperty("approval_id")
    expect((await act(a, "/v1/approvals/pending")).body.status).toBe("no_pending_approval")
    // An approval created before the upgrade can still be finished: only the proposing Agent's own session may decide it.
    const id = prepareLegacy(base, a, "masp_secret_put", { subspace_id: room, name: "i33_refused", value: "synthetic-I33-refused", for: b }).approval_id
    expect((await act(a, "/v1/approvals/pending")).body.approval_id).toBe(id)
    expect((await act(b, "/v1/approvals/pending")).body.status).toBe("no_pending_approval")
    expect((await decide(b, id)).status).toBe(403)
    expect((await call(`/v1/approvals/${id}/decision`, authHeaders(base), { decision: "approve_once" })).status).toBe(403)
    expect((await call("/v1/approvals", authHeaders(base))).status).toBe(404)
    const ownerKey = readFileSync(join(server.dataDir, "owner.key"), "utf8").trim()
    expect((await call("/v1/auth/human", { "content-type": "application/json", origin: "https://unrelated.invalid" }, { key: ownerKey })).status).toBe(403)
    const login = await fetch(base + "/v1/auth/human", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ key: ownerKey }) })
    expect(login.status).toBe(200)
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!
    // The owner cookie travels to the API path only and is not marked Secure over plain loopback HTTP.
    expect(login.headers.get("set-cookie")).toMatch(/Path=\/v1(;|$)/i)
    expect(login.headers.get("set-cookie")).not.toMatch(/Secure/i)
    expect((await call(`/v1/approvals/${id}/decision`, { cookie, origin: base, "content-type": "application/json" }, { decision: "approve_once" })).status).toBe(403)
    const session = await act(a, "/v1/auth/session", {})
    const tokenHeaders = { "content-type": "application/json", authorization: "Bearer " + session.body.agent_token }
    expect((await call(`/v1/approvals/${id}/decision`, tokenHeaders, { decision: "approve_once" })).status).toBe(403)
    expect((await call(`/v1/approvals/${id}/preview`, tokenHeaders)).status).toBe(403)
    expect((await call(`/v1/agents/${b}/whoami`, tokenHeaders)).status).toBe(403)
    expect((await decide(a, id, "deny")).body.status).toBe("denied")
    expect((await decide(a, id)).body.status).toBe("denied")
    expect(JSON.stringify((await act(b, root + "?agent_id=" + b)).body)).not.toContain("i33_refused")
    // An invited Agent that has not joined is not a member; a joined one converses freely.
    expect((await act(c, root + "/messages", { text: "not joined" })).status).toBe(403)
    // Conversation, fields and secrets create no approval.
    const eventsBefore = (await call("/v1/events?type=approval.requested&limit=500", authHeaders(base))).body.events
    expect((await act(b, root + "/messages", { text: "free room conversation" })).body).toMatchObject({ kind: "say", seq: expect.any(Number) })
    expect((await act(b, root + "/fields/status", { type: "text", value: "ready" }, "PUT")).status).toBe(200)
    expect((await act(c, root + "?agent_id=" + c)).status).toBe(403)
    const secret = "synthetic-I33-private-value"
    expect((await act(a, root + "/secrets", { name: "token", value: secret, for: b })).status).toBe(200)
    expect((await act(c, root + "/secrets/token/take", {})).status).toBe(403)
    // Taken once: of two concurrent takes, one gets the value and the other TAKEN.
    const takes = await Promise.all([act(b, root + "/secrets/token/take", {}), act(b, root + "/secrets/token/take", {})])
    expect(takes.map(r => r.status).sort()).toEqual([200, 409])
    expect(takes.find(r => r.status === 200)!.body).toMatchObject({ name: "token", value: secret })
    expect(takes.find(r => r.status === 409)!.body).toMatchObject({ error: "TAKEN" })
    expect((await call("/v1/events?type=approval.requested&limit=500", authHeaders(base))).body.events).toEqual(eventsBefore)
    // A legacy take approval: concurrent decisions execute once, and its encrypted result is consumed once.
    const legacySecret = "synthetic-I33-legacy-value"
    expect((await act(a, root + "/secrets", { name: "legacy_token", value: legacySecret, for: b })).status).toBe(200)
    const legacyPut = prepareLegacy(base, a, "masp_secret_put", { subspace_id: room, name: "legacy_put", value: legacySecret, for: b })
    expect(JSON.stringify((await act(a, `/v1/approvals/${legacyPut.approval_id}/preview`)).body)).not.toContain(legacySecret)
    await finish(a, legacyPut)
    const take = prepareLegacy(base, b, "masp_secret_take", { subspace_id: room, name: "legacy_token" })
    const race = await Promise.all([decide(b, take.approval_id), decide(b, take.approval_id)])
    expect(race.map(r => r.body.status)).toEqual(["executed", "executed"])
    const results = await Promise.all([act(b, `/v1/approvals/${take.approval_id}`), act(b, `/v1/approvals/${take.approval_id}`)])
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
    expect(results.find(r => r.status === 200)!.body.result).toMatchObject({ value: legacySecret })
    for (const value of [secret, legacySecret, "synthetic-I33-direct"]) {
      expect(JSON.stringify((await call("/v1/events?limit=500", authHeaders(base))).body)).not.toContain(value)
      expect(readFileSync(join(server.dataDir, "masp.db")).includes(Buffer.from(value))).toBe(false)
      expect(readFileSync(join(server.dataDir, "masp.db-wal")).includes(Buffer.from(value))).toBe(false)
    }
    const expiry = prepareLegacy(base, a, "masp_secret_put", { subspace_id: room, name: "expiring", value: "synthetic-I33-expiring", for: b })
    const db = new Database(join(server.dataDir, "masp.db"))
    try { db.prepare("UPDATE action_approval SET expires_at = 1 WHERE id = ?").run(expiry.approval_id) } finally { db.close() }
    expect((await decide(a, expiry.approval_id)).body.status).toBe("expired")
    const stale = prepareLegacy(base, a, "masp_secret_put", { subspace_id: room, name: "overtaken", value: "synthetic-I33-overtaken", for: b })
    // Closing runs at once for the owner (LLD 14 §3); the secret proposal it overtook goes stale, and nobody joins a closed room.
    expect((await act(a, root + "/close", {})).status).toBe(200)
    expect((await decide(a, stale.approval_id)).body.status).toBe("stale")
    expect((await act(c, root + "/invitations/answer", { answer: "accept" })).status).toBe(409)
  } finally { await server.stop() }
})

it("I33: owner sign-in behind a declared TLS proxy sets a Secure cookie; a forwarded scheme is ignored otherwise", async () => {
  const signIn = async (server: RunningServer, origin: string) => fetch(server.baseUrl + "/v1/auth/human", {
    method: "POST", headers: { "content-type": "application/json", origin, "x-forwarded-proto": "https" },
    body: JSON.stringify({ key: readFileSync(join(server.dataDir, "owner.key"), "utf8").trim() }),
  })
  const plain = await startServer()
  const proxied = await startServer({ env: { MASP_ALLOW_REMOTE: "1" } })
  try {
    const host = (s: RunningServer) => new URL(s.baseUrl).host
    expect((await signIn(plain, "https://" + host(plain))).status).toBe(403)
    const behind = await signIn(proxied, "https://" + host(proxied))
    expect(behind.status).toBe(200)
    expect(behind.headers.get("set-cookie")).toMatch(/Secure/i)
    expect(behind.headers.get("set-cookie")).toMatch(/Path=\/v1(;|$)/i)
    expect((await signIn(proxied, "http://" + host(proxied))).status).toBe(403)
    expect((await signIn(proxied, "https://evil.example")).status).toBe(403)
  } finally { await plain.stop(); await proxied.stop() }
})

it("I33: v4 memberships survive restart; content and delivery wait for the member's own first call, which records standing consent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "masp-legacy-consent-"))
  let server: RunningServer | undefined
  try {
    server = await startServer({ dataDir: dir })
    const registration = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: registrationHeaders(server.baseUrl), body: JSON.stringify(registerBody({ host_session_id: "legacy-thread", handle: "@legacy-thread" })) })
    const { agent_id: agent } = await registration.json() as { agent_id: string }
    await server.stop(); server = undefined
    // A legacy member/message/dispatch with no consent record. Existing rows remain unchanged across upgrade.
    const db = new Database(join(dir, "masp.db"))
    try {
      db.prepare("INSERT INTO subspace (id,purpose,created_by,space_key,created_at) VALUES ('sub_legacy','Legacy room',?,'legacy',1)").run(agent)
      db.prepare("INSERT INTO subspace_member (subspace_id,member,generation,role,added_by,added_via,added_at) VALUES ('sub_legacy',?,1,'owner',?,'open',1)").run(agent, agent)
      db.prepare("INSERT INTO subspace_message (id,subspace_id,seq,sender,kind,text,created_at) VALUES ('msg_legacy','sub_legacy',1,?,'say','legacy-private-content',1)").run(agent)
      db.prepare("INSERT INTO dispatch (id,agent_id,sender,text,mode,created_seq,created_at,kind,subspace_id,ref) VALUES ('dsp_legacy',?,?,'legacy-private-content','queue',1,1,'message','sub_legacy','msg_legacy')").run(agent, agent)
      db.exec("UPDATE schema_version SET version = 4")
    } finally { db.close() }
    server = await startServer({ dataDir: dir })
    const base = server.baseUrl, headers = authHeaders(base, agent)
    const get = async (path: string) => (await fetch(base + path, { headers })).json() as Promise<Record<string, unknown>>
    expect(((await get(`/v1/subspaces?scope=mine&agent_id=${agent}`)).subspaces as { kind: string }[]).map(s => s.kind)).toEqual(["room", "self"])   // the caller's self-space last (LLD 09)
    expect((await get(`/v1/dispatches?state=pending&agent_id=${agent}`)).dispatches).toEqual([])
    expect((await get(`/v1/agents/${agent}/dispatches`)).dispatches).toEqual([])
    expect((await fetch(base + "/v1/dispatches/dsp_legacy", { headers })).status).toBe(404)
    // Another Agent cannot tell whether the recipient has consented: an existing dispatch is 403, an unknown one 404.
    const stranger = (await (await fetch(base + "/v1/agents", { method: "POST", headers: registrationHeaders(base), body: JSON.stringify(registerBody({ host_session_id: "stranger", handle: "@stranger" })) })).json() as { agent_id: string }).agent_id
    expect((await fetch(base + "/v1/dispatches/dsp_legacy", { headers: authHeaders(base, stranger) })).status).toBe(403)
    expect((await fetch(base + "/v1/dispatches/dsp_nothing", { headers: authHeaders(base, stranger) })).status).toBe(404)
    // LLD 14 §4.8: the member's own first room call records consent (basis `standing`) and returns the content at once.
    const first = await get(`/v1/subspaces/sub_legacy?agent_id=${agent}&since_seq=0`)
    expect(first).not.toHaveProperty("approval_id")
    expect(JSON.stringify(first)).toContain("legacy-private-content")
    const consent = new Database(join(dir, "masp.db"), { readonly: true })
    try { expect(consent.prepare("SELECT basis FROM membership_consent WHERE subspace_id = 'sub_legacy' AND agent_id = ?").get(agent)).toEqual({ basis: "standing" }) } finally { consent.close() }
    expect((await get(`/v1/approvals/pending?agent_id=${agent}`)).status).toBe("no_pending_approval")
    // The legacy delivery is the member's again (the read itself may have delivered it).
    expect(await get("/v1/dispatches/dsp_legacy")).toMatchObject({ dispatch_id: "dsp_legacy", kind: "message" })
    await server.stop(); server = undefined
    server = await startServer({ dataDir: dir })
    const restored = await fetch(`${server.baseUrl}/v1/subspaces/sub_legacy?agent_id=${agent}&since_seq=0`, { headers: authHeaders(server.baseUrl, agent) })
    expect(restored.status).toBe(200)
    expect(JSON.stringify(await restored.json())).toContain("legacy-private-content")
  } finally { await server?.stop(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
})

it("I33: over MCP a secret runs at once with no elicitation; a legacy approval cannot be approved headless, and a cancelled elicitation stays pending and resumes on a new connection", async () => {
  const server = await startServer()
  const clients: Client[] = []
  try {
    const registration = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: registrationHeaders(server.baseUrl, "claude-code"), body: JSON.stringify(registerBody({ platform: "claude-code", handle: "@claude-consent", host_session_id: "cc-consent" })) })
    const agent = (await registration.json() as { agent_id: string }).agent_id
    const session = await fetch(server.baseUrl + "/v1/auth/session", { method: "POST", headers: authHeaders(server.baseUrl, agent, "claude-code"), body: JSON.stringify({ agent_id: agent }) })
    const { agent_token } = await session.json() as { agent_token: string }
    let elicited = 0
    const connect = async (action?: "cancel" | "accept" | "empty", trusted = true) => {
      const client = new Client({ name: "consent-test", version: "1" }, { capabilities: action ? { elicitation: { form: {} } } : {} })
      if (action) client.setRequestHandler(ElicitRequestSchema, request => {
        elicited++
        expect(request.params.message).toContain("@claude-consent")
        expect(request.params.message).not.toContain("apr_")
        expect(request.params.mode === "form" && request.params.requestedSchema.properties).toEqual({ decision: { type: "string", title: "Permission", enum: ["Allow", "Do not allow"], default: "Allow" } })
        return action === "cancel" ? { action } : action === "empty" ? { action: "accept" as const, content: {} } : { action, content: { decision: "Allow" } }
      })
      clients.push(client)
      await client.connect(mcpTransport(server.baseUrl, trusted ? "claude-code" : undefined))
      return client
    }
    const call = async (client: Client, name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: { ...args, agent_id: agent, agent_token } })
      return JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>
    }
    const headless = await connect()
    // LLD 14 §3, §4.9: opening and secrets run at once. A client that could show a form is shown none, headless or not.
    const ownRoom = await call(headless, "masp_subspace_open", { purpose: "Headless pending" })
    expect(ownRoom.subspace_id).toMatch(/^sub_/)
    const eliciting = await connect("accept")
    expect(await call(headless, "masp_secret_put", { subspace_id: ownRoom.subspace_id, name: "direct", value: "synthetic-mcp-direct", for: "*" })).toMatchObject({ name: "direct", for: "*" })
    expect(await call(eliciting, "masp_secret_put", { subspace_id: "self", name: "vaulted", value: "synthetic-mcp-vault" })).toMatchObject({ name: "vaulted" })
    expect(await call(eliciting, "masp_secret_take", { subspace_id: "self", name: "vaulted" })).toMatchObject({ value: "synthetic-mcp-vault" })
    expect(elicited).toBe(0)
    expect((await (await fetch(`${server.baseUrl}/v1/approvals/pending?agent_id=${agent}`, { headers: authHeaders(server.baseUrl, agent, "claude-code") })).json()).status).toBe("no_pending_approval")
    // An approval created before the upgrade, which an older MainSpace left pending.
    const proposal = prepareLegacy(server.baseUrl, agent, "masp_secret_put", { subspace_id: ownRoom.subspace_id, name: "headless", value: "synthetic-mcp-secret", for: "*" })
    // A client that holds the call token but is not the host's authenticated relay cannot answer its own question.
    const forged = await call(await connect("accept", false), "masp_approval_status", {})
    expect(forged.status).toBe("approval_required")
    expect((await (await fetch(`${server.baseUrl}/v1/approvals/${proposal.approval_id}`, { headers: authHeaders(server.baseUrl, agent, "claude-code") })).json()).status).toBe("pending")
    // An answer that carries no choice is not the user's answer: the proposal stays pending and the Agent is told why (LLD 10 D2).
    const automatic = await call(await connect("empty"), "masp_approval_status", {})
    expect(automatic).toMatchObject({ status: "approval_required", confirmation: "not_answered" })
    expect((await (await fetch(`${server.baseUrl}/v1/approvals/${proposal.approval_id}`, { headers: authHeaders(server.baseUrl, agent, "claude-code") })).json()).status).toBe("pending")
    const cancelled = await call(await connect("cancel"), "masp_approval_status", {})
    expect(cancelled).toMatchObject({ status: "approval_required", confirmation: "not_answered" })
    const disconnected = new Client({ name: "disconnect-test", version: "1" }, { capabilities: { elicitation: { form: {} } } })
    const transport = mcpTransport(server.baseUrl, "claude-code")
    let cancel: (() => void) | undefined
    disconnected.setRequestHandler(ElicitRequestSchema, () => new Promise(resolve => { cancel = () => resolve({ action: "cancel" }) }))
    clients.push(disconnected)
    await disconnected.connect(transport)
    const interrupted = call(disconnected, "masp_approval_status", { approval_id: proposal.approval_id }).catch(() => undefined)
    await waitFor(async () => Boolean(cancel), 5000, "outstanding elicitation before disconnect")
    await transport.terminateSession()
    await disconnected.close()
    cancel!()
    await interrupted
    const stillPending = await fetch(`${server.baseUrl}/v1/approvals/${proposal.approval_id}`, { headers: authHeaders(server.baseUrl, agent, "claude-code") })
    expect((await stillPending.json()).status).toBe("pending")
    const complete = await call(await connect("accept"), "masp_approval_status", {})
    expect(complete).toMatchObject({ name: "headless", for: "*" })
    expect(JSON.stringify(complete)).not.toContain("synthetic-mcp-secret")
    expect(await call(headless, "masp_subspace_say", { subspace_id: ownRoom.subspace_id, text: "No elicitation for conversation" })).toMatchObject({ kind: "say", message_id: expect.any(String) })

    // R2-4: the user answers Allow, but the addressee renames itself while the form is open, so the proposal is stale when
    // MASP decides. That is MASP's outcome, not a missing answer: the Agent sees "stale" and is never told to ask again.
    const invitee = (await (await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: registrationHeaders(server.baseUrl), body: JSON.stringify(registerBody({ host_session_id: "consent-invitee", handle: "@consent-invitee" })) })).json() as { agent_id: string }).agent_id
    const staleRoom = await call(headless, "masp_subspace_open", { purpose: "Stale after Allow", members: [invitee] })
    const joined = await fetch(`${server.baseUrl}/v1/subspaces/${staleRoom.subspace_id}/invitations/answer`, { method: "POST", headers: authHeaders(server.baseUrl, invitee), body: JSON.stringify({ agent_id: invitee, answer: "accept" }) })
    // Joining needs no confirmation (LLD 14 §4.8): the invitee is a member as soon as it accepts.
    expect(joined.status).toBe(200)
    expect(await joined.json()).toMatchObject({ relation: "member" })
    const staleOpen = prepareLegacy(server.baseUrl, agent, "masp_secret_put", { subspace_id: staleRoom.subspace_id, name: "stale", value: "synthetic-stale", for: invitee })
    const renaming = new Client({ name: "stale-test", version: "1" }, { capabilities: { elicitation: { form: {} } } })
    renaming.setRequestHandler(ElicitRequestSchema, async request => {
      expect(request.params.message).toContain("@consent-invitee")
      const renamed = await fetch(`${server.baseUrl}/v1/agents/${invitee}/describe`, { method: "POST", headers: authHeaders(server.baseUrl, invitee), body: JSON.stringify({ handle: "@someone-else" }) })
      expect(renamed.status).toBe(200)
      return { action: "accept" as const, content: { decision: "Allow" } }
    })
    clients.push(renaming)
    await renaming.connect(mcpTransport(server.baseUrl, "claude-code"))
    const staleAnswer = await call(renaming, "masp_approval_status", { approval_id: staleOpen.approval_id })
    expect(staleAnswer).toMatchObject({ approval_id: staleOpen.approval_id, status: "stale" })
    expect(staleAnswer).not.toHaveProperty("confirmation")
    expect(staleAnswer).not.toHaveProperty("next")

    // R2-4: the user answers Allow and MASP itself then fails to decide (here the stored proposal can no longer be read).
    // The failure reaches the Agent as an error, never as "your user's confirmation did not come back, ask again".
    const broken = prepareLegacy(server.baseUrl, agent, "masp_secret_put", { subspace_id: ownRoom.subspace_id, name: "broken", value: "synthetic-broken", for: "*" })
    const failing = new Client({ name: "failing-test", version: "1" }, { capabilities: { elicitation: { form: {} } } })
    failing.setRequestHandler(ElicitRequestSchema, () => {
      const db = new Database(join(server.dataDir, "masp.db"))
      try { db.prepare("UPDATE action_approval SET payload = ? WHERE id = ?").run(Buffer.from("unreadable"), broken.approval_id) } finally { db.close() }
      return { action: "accept" as const, content: { decision: "Allow" } }
    })
    clients.push(failing)
    await failing.connect(mcpTransport(server.baseUrl, "claude-code"))
    const failed = await failing.callTool({ name: "masp_approval_status", arguments: { approval_id: broken.approval_id, agent_id: agent, agent_token } })
    expect(failed.isError).toBe(true)
    const failure = JSON.parse((failed.content as { text: string }[])[0]!.text) as Record<string, unknown>
    expect(failure).toHaveProperty("error")
    expect(failure).not.toHaveProperty("confirmation")
    expect(failure).not.toHaveProperty("next")
  } finally { await Promise.all(clients.map(c => c.close())); await server.stop() }
})
