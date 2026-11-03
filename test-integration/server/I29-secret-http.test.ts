import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { expect, it } from "vitest"
import { startServer, type RunningServer } from "../helpers/server.js"
import { agents, consented as ok, consentedRequest as request, joinMembers } from "../helpers/subspaces.js"

it("I29: encrypted persistence, single consumption under contention and no plaintext in other responses", async () => {
  const dir = mkdtempSync(join(tmpdir(), "masp-secret-it-"))
  let server: RunningServer | undefined
  try {
    server = await startServer({ dataDir: dir })
    let base = server.baseUrl
    const [a, b, c] = await agents(base, ["secret-owner", "secret-member", "secret-other"])
    const { subspace_id: id } = await ok<{ subspace_id: string }>(base, "/v1/subspaces", { agent_id: a, purpose: "Secrets", members: [b, c] })
    await joinMembers(base, id, [b!, c!])
    const root = "/v1/subspaces/" + id, value = "synthetic-secret-not-a-real-credential"
    const put = { agent_id: a, name: "token", value, for: b, idempotency_key: "secret" }
    await ok(base, root + "/secrets", put)
    await ok(base, root + "/secrets", put)
    expect((await request(base, root + "/secrets", { ...put, idempotency_key: "different" })).status).toBe(409)
    const key = readFileSync(join(dir, "secret.key"), "utf8")
    expect(Buffer.from(key.trim(), "base64url")).toHaveLength(32)
    if (process.platform !== "win32") expect(statSync(join(dir, "secret.key")).mode & 0o077).toBe(0)
    await server.stop(); server = undefined
    server = await startServer({ dataDir: dir }); base = server.baseUrl
    expect(readFileSync(join(dir, "secret.key"), "utf8")).toBe(key)
    for (const who of [a, c]) expect((await request(base, root + "/secrets/token/take", { agent_id: who })).status).toBe(403)
    expect((await request(base, root + "/secrets/token/take", { agent_id: "prn_local" })).status).toBe(403)   // owner: CONTENT_PRIVATE (LLD 09 §15)
    for (const path of [root + "?agent_id=" + a, "/v1/events?limit=500", "/v1/dispatches?agent_id=" + b, "/v1/roster?agent_id=" + b]) expect(JSON.stringify(await ok(base, path))).not.toContain(value)
    const race = await Promise.all([request(base, root + "/secrets/token/take", { agent_id: b }), request(base, root + "/secrets/token/take", { agent_id: b })])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    expect(race.find(r => r.status === 200)!.body.value).toBe(value)
    await ok(base, root + "/secrets", { agent_id: a, name: "wildcard", value, for: "*" })
    const anyRace = await Promise.all([request(base, root + "/secrets/wildcard/take", { agent_id: b }), request(base, root + "/secrets/wildcard/take", { agent_id: c })])
    expect(anyRace.map(r => r.status).sort()).toEqual([200, 409])
    expect(readFileSync(join(dir, "masp.db")).includes(Buffer.from(value))).toBe(false)
  } finally { await server?.stop(); rmSync(dir, { recursive: true, force: true }) }
}, 30000)
