import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

// LLD 15 §9 (owner 2026-12-10: built before LLD 16) on all three hosts. An Agent on each host puts a key in the global
// secrets; every Agent on the other hosts takes it, twice, and it is not used up; each is told at its next request. The
// same value under another name creates nothing; another Agent's value under the same name is NOT_YOURS; the owner's key
// cannot take one; the first take by each Agent is recorded; no route, page, log or ledger row has a value.
const available = harnesses.filter((h) => h.available())

describe.skipIf(available.length < 2)(`[${available.map((h) => h.platform).join(", ")}]`, () => {
  let server: RunningServer
  let output = ""
  const rigs: Rig[] = []
  const values = Object.fromEntries(available.map((h) => [h.platform, `synthetic-global-${h.platform}-9f8e7d`]))

  beforeAll(async () => {
    server = await startServer()
    server.proc.stdout?.on("data", (d) => { output += String(d) })
    server.proc.stderr?.on("data", (d) => { output += String(d) })
    for (const h of available) { const rig = await h.open(); await rig.install(server.baseUrl); rigs.push(rig) }
  }, 420_000)
  afterAll(async () => { await server?.stop(); for (const rig of rigs) await rig.close() })

  type Agent = { agent_id: string; handle: string; host_session_id: string }
  const agentOf = async (s: HostSession) => ((await get(server.baseUrl, "/v1/agents?limit=200")).json.agents as Agent[]).find((a) => a.host_session_id === s.id)

  it("I88: a key one agent puts is taken by every agent on every other host, as often as needed, and shown to no person", async () => {
    const sessions: { rig: Rig; s: HostSession; agent: Agent; platform: string }[] = []
    for (const [i, rig] of rigs.entries()) {
      const s = await rig.openSession(`Agent ${i}`, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 15_000, `agent ${i} registered`)
      sessions.push({ rig, s, agent: (await agentOf(s))!, platform: available[i]!.platform })
    }

    for (const owner of sessions) {
      const name = `key_${owner.platform.replace("-", "_")}`
      expect(await owner.rig.callTool(owner.s, "masp_secret_put", { subspace_id: "all", name, value: values[owner.platform] })).toMatchObject({ name, result: "stored" })
      for (const other of sessions.filter((x) => x !== owner)) {
        // Taken twice: not used up.
        for (let n = 0; n < 2; n++) expect(await other.rig.callTool(other.s, "masp_secret_take", { subspace_id: "all", name })).toMatchObject({ name, value: values[owner.platform] })
        // Told at its next request, by name only.
        const queued = JSON.stringify((await get(server.baseUrl, `/v1/dispatches?agent_id=${other.agent.agent_id}`)).json)
        expect(queued).toContain(`the global secret \\"${name}\\"`)
        expect(queued).not.toContain(values[owner.platform])
        // The same value under another name creates nothing; another agent's value under this name is refused.
        expect(await other.rig.callTool(other.s, "masp_secret_put", { subspace_id: "all", name: `${name}_copy`, value: values[owner.platform] })).toMatchObject({ error: "ALREADY_SHARED" })
        expect(await other.rig.callTool(other.s, "masp_secret_put", { subspace_id: "all", name, value: `${values[other.platform]}-mine` })).toMatchObject({ error: "NOT_YOURS" })
      }
      // The names are listed for every agent; values are not.
      const found = JSON.stringify(await sessions[0]!.rig.callTool(sessions[0]!.s, "masp_tool_find", { path: "secrets" }))
      expect(found).toContain(`secrets/${name}`)
      expect(found).not.toContain(values[owner.platform])
    }

    // The owner's key cannot take one.
    const anyName = `key_${sessions[0]!.platform.replace("-", "_")}`
    const ownerKey = readFileSync(join(server.dataDir, "owner.key"), "utf8").trim()
    const owned = await fetch(`${server.baseUrl}/v1/subspaces/all/secrets/${anyName}/take`, { method: "POST", headers: { authorization: `Bearer ${ownerKey}`, origin: server.baseUrl, "content-type": "application/json" }, body: JSON.stringify({ agent_id: "prn_local" }) })
    expect(owned.status).not.toBe(200)
    expect(await owned.text()).not.toContain(values[sessions[0]!.platform])

    // The first take by each agent is on record, with its count; the owner sees names and takers, never a value.
    const listed = (await get(server.baseUrl, "/v1/secrets")).json as { secrets: { name: string; put_by: string; taken_by: { handle: string; count: number }[] }[] }
    for (const owner of sessions) {
      const row = listed.secrets.find((s) => s.name === `key_${owner.platform.replace("-", "_")}`)!
      expect(row.put_by).toBe(owner.agent.handle)
      expect(row.taken_by.map((t) => ({ handle: t.handle, count: t.count })).sort((a, b) => a.handle.localeCompare(b.handle)))
        .toEqual(sessions.filter((x) => x !== owner).map((x) => ({ handle: x.agent.handle, count: 2 })).sort((a, b) => a.handle.localeCompare(b.handle)))
    }
    const events = (await get(server.baseUrl, "/v1/events?limit=500")).json as { events: { type: string }[] }
    expect(events.events.filter((e) => e.type === "secret.global_taken")).toHaveLength(sessions.length * (sessions.length - 1))

    // The dashboard's Secrets panel (owner 2026-12-10) reads the same owner route; the page itself holds no value.
    const page = await (await fetch(server.baseUrl + "/")).text()
    expect(page).toContain('id="view-secrets"')
    expect(page).toContain('fetch("/v1/secrets")')
    // No route, page, log or ledger row has a value; the database holds only sealed copies.
    const everything = JSON.stringify([listed, events, (await get(server.baseUrl, "/v1/connectors")).json]) + page + output
      + readFileSync(join(server.dataDir, "masp.db")).toString("latin1")
    for (const value of Object.values(values)) expect(everything).not.toContain(value)
  }, 300_000)
})
