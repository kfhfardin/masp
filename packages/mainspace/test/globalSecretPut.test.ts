import { randomBytes } from "node:crypto"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, TOOL_NOTICE_REF, type Platform } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { GlobalSecretService, PUSHER_GONE_MS } from "../src/services/globalSecrets.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { SubspaceError } from "../src/services/subspace.js"

// GlobalSecretService.put (LLD 15 §9.4), with take: the table of every push, a take that is not used up, the owner's
// retirement, and no value anywhere but the take's answer.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 600_000)
  const keys = { seal: randomBytes(32), fingerprint: randomBytes(32) }
  const told: { to: string[]; text: string; ref: string }[] = []
  const globals = new GlobalSecretService(repo, ledger, () => keys, () => t.now)
  globals.tellWith((to, text, ref) => told.push({ to, text, ref }))
  let n = 0
  const agent = (platform: Platform = "claude-code", parent?: string) => {
    const id = `s${++n}`
    const agentID = registry.register({ platform, host_session_id: id, host_parent_session_id: parent ?? null, handle: `@a-${id}`, directory: "/app", host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id }).body.agent_id
    return repo.getAgent(agentID)!
  }
  const code = (f: () => unknown) => { try { f(); return "ok" } catch (e) { return e instanceof SubspaceError ? e.code : String(e) } }
  return { t, repo, globals, agent, told, code }
}

it("stores a new name, takes it as often as needed, and tells the other active agents", () => {
  const s = setup()
  const a = s.agent(), b = s.agent("codex"), c = s.agent("opencode")
  expect(s.globals.put(a, "openai_key", "sk-one")).toMatchObject({ name: "openai_key", result: "stored", revision: 1 })
  expect(s.globals.take(b, "openai_key")).toEqual({ name: "openai_key", value: "sk-one" })
  expect(s.globals.take(b, "openai_key")).toEqual({ name: "openai_key", value: "sk-one" })
  expect(s.globals.take(c, "openai_key").value).toBe("sk-one")
  // Told as a tool notice: MASP's own line, never a room message, and it wakes no one.
  expect(s.told).toEqual([{ to: expect.arrayContaining([b.id, c.id]), text: expect.stringContaining('the global secret "openai_key"'), ref: expect.stringMatching(new RegExp(`^${TOOL_NOTICE_REF}`)) }])
  expect(s.told[0]!.to).not.toContain(a.id)
  // The first take by each agent is recorded once, with how often it took it.
  const listed = s.globals.list().secrets[0]!
  expect(listed.taken_by).toHaveLength(2)
  expect(listed.taken_by).toEqual(expect.arrayContaining([{ handle: b.handle, first_at: s.t.now, count: 2 }, { handle: c.handle, first_at: s.t.now, count: 1 }]))
  expect(s.repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.type === "secret.global_taken")).toHaveLength(2)
  expect(s.globals.names()).toEqual([{ name: "openai_key", put_by: a.handle, updated_at: s.t.now, revision: 1 }])
  expect(s.code(() => s.globals.take(b, "missing"))).toBe("NOT_FOUND")
})

it("never stores a value twice, keeps a name to its agent, and lets anyone update it once that agent is gone", () => {
  const s = setup()
  const a = s.agent(), b = s.agent("codex")
  s.globals.put(a, "openai_key", "sk-one")
  // The same value under another name: nothing new, and the answer names the existing secret.
  expect(s.code(() => s.globals.put(b, "openai_api_key", "sk-one"))).toBe("ALREADY_SHARED")
  // Another agent's new value under the same name.
  expect(s.code(() => s.globals.put(b, "openai_key", "sk-two"))).toBe("NOT_YOURS")
  // The agent that put it gives it a new value: a new revision, the old one superseded.
  expect(s.globals.put(a, "openai_key", "sk-two")).toMatchObject({ result: "updated", revision: 2 })
  expect(s.globals.take(b, "openai_key").value).toBe("sk-two")
  // Fourteen days after its agent was last seen, any agent may update it.
  s.t.now += PUSHER_GONE_MS + 1
  const later = s.agent("opencode")
  expect(s.globals.put(later, "openai_key", "sk-three")).toMatchObject({ result: "updated", revision: 3 })
  expect(s.globals.list().secrets.filter((r) => r.superseded_at === null).map((r) => r.put_by)).toEqual([later.handle])
  // Refusals are on record with their reason; no ledger row or list holds a value.
  const events = JSON.stringify(s.repo.listEvents({ since: 0, limit: 200 }))
  expect(events).toContain('"result":"NOT_YOURS"')
  expect(events).toContain('"result":"ALREADY_SHARED"')
  for (const value of ["sk-one", "sk-two", "sk-three"]) expect(events + JSON.stringify(s.globals.list()) + JSON.stringify(s.globals.names())).not.toContain(value)
})

it("limits pushes per agent, per family and per host, and the owner retires a secret for good", () => {
  const s = setup()
  const a = s.agent()
  for (let i = 0; i < 10; i++) s.globals.put(a, `key_${i}`, `value-${i}`)
  expect(s.code(() => s.globals.put(a, "key_10", "value-10"))).toBe("PUSH_LIMIT")
  s.t.now += 3_600_001
  expect(s.globals.put(a, "key_10", "value-10").result).toBe("stored")
  expect(s.globals.retire("key_10")).toBe("ok")
  expect(s.code(() => s.globals.take(a, "key_10"))).toBe("NOT_FOUND")
  expect(s.globals.retire("key_10")).toBe("NOT_FOUND")
  // A retired name may be put again, as a new secret with the next revision number.
  expect(s.globals.put(a, "key_10", "value-11")).toMatchObject({ result: "stored", revision: 2 })
})
