import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { authHeaders, mcpTransport, registerBody, registrationHeaders, sessionToken, startServer, type RunningServer } from "../helpers/server.js"

const raw = async (base: string, path: string, headers: Record<string, string>, body?: unknown, method = body === undefined ? "GET" : "POST") => {
  const r = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: await r.json().catch(() => null) as Record<string, any> }
}
const register = async (base: string, name: string, platform: "opencode" | "claude-code" = "opencode", origin: "live" | "backfill" = "live") =>
  (await raw(base, "/v1/agents", registrationHeaders(base, platform), registerBody({ platform, host_session_id: name, handle: "@" + name, origin }))).body.agent_id as string

it("I44: self-spaces — v5→v6 migration, live and lazy provisioning, the self alias over HTTP and MCP, privacy, vault and keep with no approval, and no values in events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "masp-i44-"))
  let server: RunningServer | undefined
  try {
    // A v5 database with a work line and a legacy room: migration clears the line, provisions nothing, keeps the room.
    server = await startServer({ dataDir: dir })
    let base = server.baseUrl
    const legacy = await register(base, "legacy-agent", "opencode", "backfill")   // backfill: no self-space yet
    await server.stop(); server = undefined
    const v5 = new Database(join(dir, "masp.db"))
    try {
      v5.prepare("UPDATE agent SET working_on = 'LEGACY_PROMPT_TEXT', working_on_at = 1 WHERE id = ?").run(legacy)
      v5.exec("UPDATE schema_version SET version = 5")
    } finally { v5.close() }
    server = await startServer({ dataDir: dir }); base = server.baseUrl
    const db = () => new Database(join(dir, "masp.db"), { readonly: true })
    {
      const check = db()
      try {
        expect(check.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 11 })
        expect(check.prepare("SELECT working_on FROM agent WHERE id = ?").get(legacy)).toEqual({ working_on: null })
        expect(check.prepare("SELECT count(*) n FROM subspace WHERE kind = 'self'").get()).toEqual({ n: 0 })   // no bulk provisioning
      } finally { check.close() }
    }

    // Live registration provisions in the same transaction; backfill does not; first use provisions lazily.
    const a = await register(base, "self-owner"), b = await register(base, "self-other"), c = await register(base, "self-mcp", "claude-code")
    const hist = await register(base, "self-history", "opencode", "backfill")
    const owner = authHeaders(base), asA = authHeaders(base, a), asB = authHeaders(base, b), asHist = authHeaders(base, hist)
    const opened = (await raw(base, "/v1/events?type=subspace.opened&limit=100", owner)).body.events as { actor: string; payload: { kind?: string } }[]
    expect(opened.filter(e => e.payload.kind === "self").map(e => e.actor).sort()).toEqual([a, b, c].sort())
    expect((await raw(base, `/v1/subspaces/self?agent_id=${hist}`, asHist)).body).toMatchObject({ kind: "self", relation: "owner" })
    const selfA = (await raw(base, `/v1/roster?agent_id=${a}`, asA)).body.subspaces.self.subspace_id as string

    // HTTP: notes and fields without a prompt; `to` refused; governance refused.
    expect((await raw(base, "/v1/subspaces/self/messages", asA, { agent_id: a, text: "NOTE_VALUE decided to ship" })).status).toBe(200)
    expect((await raw(base, "/v1/subspaces/self/fields/task", asA, { agent_id: a, type: "text", value: "FIELD_VALUE" }, "PUT")).status).toBe(200)
    expect((await raw(base, "/v1/subspaces/self/messages", asA, { agent_id: a, text: "x", to: [b] })).body.error).toBe("SELF_SPACE_PRIVATE")
    for (const [path, body] of [["/invitations", { agent_id: a, agent: b }], ["/close", { agent_id: a }], ["/leave", { agent_id: a }]] as const)
      expect((await raw(base, "/v1/subspaces/self" + path, asA, body)).body.error).toBe("SELF_SPACE_PRIVATE")

    // Privacy: other Agents and the MainSpace owner get NOT_FOUND and never see it listed; the owner's roster view is refused.
    expect((await raw(base, `/v1/subspaces/${selfA}?agent_id=${b}`, asB)).status).toBe(404)
    expect((await raw(base, `/v1/subspaces/${selfA}/requests`, asB, { agent_id: b, note: "let me in" })).status).toBe(404)
    expect((await raw(base, `/v1/subspaces/${selfA}`, owner)).status).toBe(404)
    expect([401, 403]).toContain((await raw(base, `/v1/roster?agent_id=${a}`, owner)).status)
    for (const list of [(await raw(base, "/v1/subspaces?scope=all&state=all", owner)).body, (await raw(base, `/v1/subspaces?scope=all&agent_id=${b}`, asB)).body])
      expect(JSON.stringify(list)).not.toContain(selfA)
    expect(((await raw(base, `/v1/subspaces?scope=mine&agent_id=${a}`, asA)).body.subspaces as { kind: string }[]).at(-1)).toMatchObject({ kind: "self" })

    // Vault: put and reveal with no prompt or approval (LLD 14 §4.9); a reveal is not consumed; a newer value retires the old.
    expect((await raw(base, "/v1/subspaces/self/secrets", asA, { agent_id: a, name: "token", value: "VAULT_VALUE_1" })).body).toMatchObject({ state: "stored" })
    for (let i = 0; i < 2; i++) {
      const revealed = await raw(base, "/v1/subspaces/self/secrets/token/take", asA, { agent_id: a })
      expect(revealed.status).toBe(200)
      expect(revealed.body).toEqual({ name: "token", value: "VAULT_VALUE_1" })
    }
    expect((await raw(base, "/v1/subspaces/self/secrets/token/take", asB, { agent_id: b })).body.error).toBeDefined()   // b's own vault has no token
    expect((await raw(base, `/v1/subspaces/${selfA}/secrets/token/take`, asB, { agent_id: b })).status).toBe(404)
    await raw(base, "/v1/subspaces/self/secrets", asA, { agent_id: a, name: "token", value: "VAULT_VALUE_2" })
    expect((await raw(base, "/v1/subspaces/self/secrets/token/take", asA, { agent_id: a })).body.value).toBe("VAULT_VALUE_2")
    expect(((await raw(base, `/v1/subspaces/self?agent_id=${a}`, asA)).body.secrets as { state: string }[]).map(s => s.state)).toEqual(["retired", "stored"])

    // Keep: a room secret taken with keep is filed into the taker's vault without re-entering it.
    // LLD 14 §3, §4.8, §4.9: opening, joining, handing over and taking run at once.
    const room = (await raw(base, "/v1/subspaces", asA, { agent_id: a, purpose: "I44 handoff", members: [b] })).body.subspace_id as string
    expect((await raw(base, `/v1/subspaces/${room}/invitations/answer`, asB, { agent_id: b, answer: "accept" })).body).toMatchObject({ relation: "member" })
    expect((await raw(base, `/v1/subspaces/${room}/secrets`, asA, { agent_id: a, name: "handoff", for: b, value: "KEPT_VALUE" })).status).toBe(200)
    const take = await raw(base, `/v1/subspaces/${room}/secrets/handoff/take`, asB, { agent_id: b, keep: true })
    expect(take.body).toEqual({ name: "handoff", value: "KEPT_VALUE", kept: true })
    expect((await raw(base, `/v1/subspaces/${room}/secrets/handoff/take`, asB, { agent_id: b })).body.error).toBe("TAKEN")
    expect(((await raw(base, `/v1/subspaces/self?agent_id=${b}`, asB)).body.secrets as { name: string; state: string }[])).toEqual([expect.objectContaining({ name: "handoff", state: "stored" })])

    // MCP: the same alias through the tool surface, with no form for a reveal.
    let elicited = 0
    const client = new Client({ name: "i44", version: "1" }, { capabilities: { elicitation: { form: {} } } })
    client.setRequestHandler(ElicitRequestSchema, () => { elicited++; return { action: "accept", content: { decision: "Allow" } } })
    try {
      await client.connect(mcpTransport(base, "claude-code"))
      const call = async (name: string, args: Record<string, unknown>) => {
        const r = await client.callTool({ name, arguments: { agent_id: c, agent_token: await sessionToken(base, c), ...args } })
        return { error: Boolean(r.isError), body: (r.structuredContent ?? JSON.parse((r.content as { text: string }[])[0]!.text)) as Record<string, any> }
      }
      expect((await call("masp_subspace_say", { subspace_id: "self", text: "MCP_NOTE" })).error).toBe(false)
      expect((await call("masp_field_set", { subspace_id: "self", name: "next", type: "text", value: "MCP_FIELD" })).error).toBe(false)
      expect((await call("masp_secret_put", { subspace_id: "self", name: "mcp_token", value: "MCP_VAULT" })).body).toMatchObject({ state: "stored" })
      const read = await call("masp_subspace_read", { subspace_id: "self" })
      expect(read.body.messages.filter((m: { kind: string }) => m.kind === "say").map((m: { text: string }) => m.text)).toEqual(["MCP_NOTE"])   // c's own space only
      expect(read.body.fields).toEqual([expect.objectContaining({ name: "next", value: "MCP_FIELD" })])
      expect((await call("masp_secret_take", { subspace_id: "self", name: "mcp_token" })).body).toMatchObject({ value: "MCP_VAULT" })
      expect(elicited).toBe(0)
      expect((await call("masp_subspace_invite", { subspace_id: "self", agent: b })).error).toBe(true)
    } finally { await client.close() }

    // No approval was created for any of it; nothing private in events, the owner's dispatches, or at rest.
    { const check = db(); try { expect(check.prepare("SELECT count(*) n FROM action_approval").get()).toEqual({ n: 0 }) } finally { check.close() } }
    const ledger = JSON.stringify((await raw(base, "/v1/events?limit=1000", owner)).body)
    const ownerDispatches = JSON.stringify((await raw(base, "/v1/dispatches?limit=200", owner)).body)
    for (const value of ["NOTE_VALUE", "FIELD_VALUE", "VAULT_VALUE_1", "VAULT_VALUE_2", "KEPT_VALUE", "MCP_NOTE", "MCP_FIELD", "MCP_VAULT", "LEGACY_PROMPT_TEXT"]) {
      expect(ledger).not.toContain(value)
      expect(ownerDispatches).not.toContain(value)
    }
    await server.stop(); server = undefined
    const check = db()
    try {
      const rows = JSON.stringify(["subspace_message", "subspace_field", "subspace_receipt"].map(t => check.prepare(`SELECT * FROM ${t}`).all()))
      for (const value of ["NOTE_VALUE", "FIELD_VALUE", "MCP_NOTE", "MCP_FIELD"]) expect(rows).not.toContain(value)
      expect(readFileSync(join(dir, "masp.db")).includes(Buffer.from("VAULT_VALUE"))).toBe(false)
    } finally { check.close() }
  } finally { await server?.stop(); rmSync(dir, { recursive: true, force: true }) }
}, 120_000)
