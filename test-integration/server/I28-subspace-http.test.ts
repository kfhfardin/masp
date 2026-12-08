import { afterAll, beforeAll, expect, it } from "vitest"
import type { SubspaceSummary, SubspaceView, Message, Dispatch } from "@masp/shared"
import { registerBody, startServer, type RunningServer } from "../helpers/server.js"
import { agents, consented as ok, consentedRequest as request, joinMembers } from "../helpers/subspaces.js"
import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

let server: RunningServer
beforeAll(async () => { server = await startServer({ env: { MASP_SUBSPACE_MAX_MEMBERS: "3" } }) })
afterAll(async () => { await server?.stop() })

it("I28: upgrades schema v3 without losing agents or dispatches, and restart is idempotent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "masp-v3-upgrade-"))
  const db = new Database(join(dir, "masp.db"))
  db.exec(readFileSync("packages/mainspace/src/db/schema.sql", "utf8"))
  db.exec(`ALTER TABLE agent ADD COLUMN summary TEXT; ALTER TABLE agent ADD COLUMN described_at INTEGER;
    ALTER TABLE agent ADD COLUMN working_on TEXT; ALTER TABLE agent ADD COLUMN working_on_at INTEGER;
    UPDATE schema_version SET version = 3;
    INSERT INTO principal VALUES ('prn_local', 'legacy', 1);
    INSERT INTO agent (id,principal_id,kind,platform,host_session_id,handle,directory,host_version,agent_key_hash,origin,presence,created_at,host_created_at,host_updated_at,last_seen)
      VALUES ('agt_legacy','prn_local','thread','opencode','ses_legacy','@legacy','C:/legacy','old','hash','backfill','offline',1,1,1,1);
    CREATE TABLE dispatch (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), sender TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'queue', idempotency_key TEXT, created_seq INTEGER NOT NULL, created_at INTEGER NOT NULL, delivered_at INTEGER, delivered_via TEXT, acknowledged_at INTEGER, ack_note TEXT);
    INSERT INTO dispatch (id,agent_id,sender,text,mode,created_seq,created_at) VALUES ('dsp_legacy','agt_legacy','prn_local','preserve me','queue',1,1);`)
  db.close()
  let upgraded: RunningServer | undefined
  try {
    for (let run = 0; run < 2; run++) {
      upgraded = await startServer({ dataDir: dir })
      expect(await ok(upgraded.baseUrl, "/v1/dispatches/dsp_legacy")).toMatchObject({ text: "preserve me", kind: "owner", state: "pending" })
      expect(await ok(upgraded.baseUrl, "/v1/agents/agt_legacy")).toMatchObject({ handle: "@legacy" })
      await upgraded.stop(); upgraded = undefined
    }
    const check = new Database(join(dir, "masp.db"), { readonly: true })
    try { expect(check.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 11 }) } finally { check.close() }
  } finally { await upgraded?.stop(); rmSync(dir, { recursive: true, force: true }) }
})

it("I28: HTTP room lifecycle, invitations, requests, fields, scoped reads and persistent membership", async () => {
  const base = server.baseUrl
  const [a, b, c, d] = await agents(base, ["http-owner", "http-member", "http-requester", "http-invitee"])
  const payload = { agent_id: a, purpose: "HTTP review", members: [b], idempotency_key: "open" }
  const opened = await request<SubspaceSummary>(base, "/v1/subspaces", payload)
  expect(opened.status).toBe(200)
  const id = opened.body.subspace_id, root = "/v1/subspaces/" + id
  await joinMembers(base, id, [b!])
  expect((await ok<SubspaceSummary>(base, "/v1/subspaces", payload)).subspace_id).toBe(id)
  expect((await request(base, "/v1/subspaces", { ...payload, members: ["@no-agent"], idempotency_key: "bad" })).status).toBe(400)
  expect((await request(base, "/v1/subspaces", { ...payload, members: [b, c, d], idempotency_key: "cap" })).status).toBe(400)
  const outside = await request(base, root + "?agent_id=" + c)
  expect(outside.status).toBe(403)
  expect(outside.body).not.toHaveProperty("messages")
  const list = await ok<{ subspaces: SubspaceSummary[] }>(base, "/v1/subspaces?scope=all&agent_id=" + c)
  expect(list.subspaces[0]!.relation).toBe("none")
  for (const q of ["limit=-1", "limit=NaN", "since_seq=-2"]) expect((await request(base, root + "?" + q)).status).toBe(400)
  await ok(base, root + "?agent_id=" + b)
  const m1 = await ok<Message>(base, root + "/messages", { agent_id: a, text: "first private line", to: [b, b], idempotency_key: "say" })
  expect((await ok<Message>(base, root + "/messages", { agent_id: a, text: "first private line", idempotency_key: "say" })).message_id).toBe(m1.message_id)
  const m2 = await ok<Message>(base, root + "/messages", { agent_id: a, text: "second private line" })
  const page = await ok<SubspaceView>(base, root + `?agent_id=${b}&since_seq=${m1.seq - 1}&limit=1&details=1`)
  expect(page.messages.map(m => m.message_id)).toEqual([m1.message_id])
  const pending = await ok<{ dispatches: Dispatch[] }>(base, "/v1/dispatches?state=pending&agent_id=" + b)
  expect(pending.dispatches.filter(x => x.kind === "message").map(x => x.ref)).toEqual([m2.message_id])
  // An Agent's default read is the bare minimum: only what it has not read yet, no member list, fields or shared files.
  const compact = await ok<{ messages: { seq: number; from: string; text: string }[]; members?: unknown; fields?: unknown; more: string }>(base, root + `?agent_id=${b}`)
  expect(compact.messages.map(m => m.text)).toEqual(["second private line"])
  expect(compact).not.toHaveProperty("members")
  expect(compact).not.toHaveProperty("fields")
  expect(compact.more).toContain("details: true")
  expect((await ok<{ messages: unknown[] }>(base, root + `?agent_id=${b}`)).messages).toEqual([])
  for (const [type, value] of [["text", "draft"], ["number", 2], ["bool", true], ["json", { a: 1 }], ["agent", b], ["url", "https://example.invalid/report"]]) {
    await ok(base, root + "/fields/" + type, { agent_id: a, type, value }, "PUT")
  }
  expect((await request(base, root + "/fields/bad", { agent_id: a, type: "number", value: "no" }, "PUT")).status).toBe(400)
  expect((await request(base, root + "/invitations", { agent_id: b, agent: d })).status).toBe(403)
  await ok(base, root + "/invitations", { agent_id: a, agent: d })
  await ok(base, root + "/invitations/answer", { agent_id: d, answer: "decline" })
  expect((await request(base, root + "/invitations/answer", { agent_id: d, answer: "accept" })).status).toBe(409)
  await ok(base, root + "/requests", { agent_id: c, note: "can help" })
  await ok(base, root + "/requests/answer", { agent_id: a, agent: c, answer: "approve" })
  await joinMembers(base, id, [c!])
  await ok(base, root + "/requests", { agent_id: d, note: "request instead" })
  await ok(base, root + "/requests/answer", { agent_id: a, agent: d, answer: "deny", reason: "not needed" })
  expect((await request(base, root + "/requests", { agent_id: d, note: "again" })).status).toBe(429)
  expect((await request(base, root + "/remove", { agent_id: a, member: b, reason: "" })).status).toBe(400)
  await ok(base, root + "/remove", { agent_id: a, member: b, reason: "test violation" })
  await ok(base, root + "/messages", { agent_id: a, text: "after removal" })
  const ended = await ok<SubspaceView>(base, root + "?agent_id=" + b + "&details=1")
  expect(ended.messages.some(m => m.text === "after removal")).toBe(false)
  expect(ended.fields).toEqual([])
  expect((await request(base, root + "/messages", { agent_id: b, text: "not allowed" })).status).toBe(403)
  await ok(base, root + "/leave", { agent_id: c })
  const offline = await ok<{ agent_id: string }>(base, "/v1/agents", registerBody({ host_session_id: "offline-member", handle: "@offline-member", origin: "backfill" }))
  await ok(base, root + "/invitations", { agent_id: a, agent: offline.agent_id })
  await ok(base, root + "/invitations/answer", { agent_id: offline.agent_id, answer: "accept" })
  await ok(base, root + "/messages", { agent_id: a, text: "wait for the offline member" })
  const membership = await ok<SubspaceView>(base, root + "?agent_id=" + a + "&details=1")
  expect(membership.members.find(m => m.id === offline.agent_id)).toMatchObject({ presence: "offline", ended_at: null })
  const waiting = await ok<{ dispatches: Dispatch[] }>(base, "/v1/dispatches?state=pending&agent_id=" + offline.agent_id)
  expect(waiting.dispatches.some(x => x.text === "wait for the offline member")).toBe(true)
  await ok(base, root + "/close", { agent_id: a })
  expect((await request(base, root + "/messages", { agent_id: a, text: "closed" })).status).toBe(409)
  const events = await ok<{ events: { type: string; actor: string; payload: unknown }[] }>(base, "/v1/events?limit=500")
  expect(events.events.find(e => e.type === "subspace.opened")!.actor).toBe(a)
  expect(events.events.find(e => e.type === "subspace.member_removed")!.actor).toBe(a)
  expect(JSON.stringify(events)).not.toContain("first private line")
})
