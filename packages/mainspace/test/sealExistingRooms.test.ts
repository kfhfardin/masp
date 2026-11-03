import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { sealExistingRooms } from "../src/services/confidentiality.js"
import { DispatchService } from "../src/services/dispatch.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { AesGcmSecretKey, contentCipher } from "../src/services/secret.js"
import { SubspaceService } from "../src/services/subspace.js"

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

// A room written by a pre-0.11 server: plaintext content and an owner observer membership.
function legacy(path: string) {
  const repo = SqliteRepository.open(path)
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "owner", 1)
  const ledger = new Ledger(repo), dispatch = new DispatchService(repo, ledger)
  const registry = new RegistryService(repo, ledger)
  const rooms = new SubspaceService(repo, ledger, dispatch, AesGcmSecretKey.random())
  const add = (n: string) => registry.register({ platform: "opencode", host_session_id: n, handle: "@" + n, directory: "C:/p", host_version: "t", host_created_at: 1, host_updated_at: 1, origin: "live", idempotency_key: n }).body.agent_id
  const a = add("a"), b = add("b")
  const id = rooms.open({ agent_id: a, purpose: "Legacy", members: [b] }).subspace.subspace_id
  repo.insertMember({ subspace_id: id, member: LOCAL_PRINCIPAL_ID, role: "observer", added_by: a, added_via: "open", added_at: 1, last_read_seq: 0, ended_at: null, ended_by: null, end_reason: null, ended_seq: null })
  rooms.say(id, { agent_id: a, text: "legacy plaintext plan" })
  rooms.fieldSet(id, "status", { agent_id: a, type: "text", value: "legacy plaintext field" })
  repo.close()
  return id
}

it("seals legacy room content in place, ends owner observers, verifies against the ledger and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "masp-seal-")); dirs.push(dir)
  const path = join(dir, "masp.db")
  const id = legacy(path)
  const repo = SqliteRepository.open(path, contentCipher(AesGcmSecretKey.random()))
  try {
    repo.migrate()
    expect(repo.countPlaintext()).toBeGreaterThan(0)
    const report = sealExistingRooms(repo, new Ledger(repo))
    expect(report).toMatchObject({ observers_ended: 1, mismatches: [], plaintext_left: 0 })
    expect(report.messages_verified).toBeGreaterThanOrEqual(2)
    expect(repo.getMember(id, LOCAL_PRINCIPAL_ID)).toMatchObject({ end_reason: "confidentiality_migration" })
    expect(repo.listMessages(id, 0, 100).map(m => m.text)).toContain("legacy plaintext plan")   // still readable by members
    expect(sealExistingRooms(repo, new Ledger(repo))).toMatchObject({ sealed: [], observers_ended: 0, plaintext_left: 0 })
  } finally { repo.close() }
  const raw = new Database(path, { readonly: true })
  try {
    const dump = JSON.stringify([raw.prepare("SELECT * FROM subspace_message").all(), raw.prepare("SELECT * FROM subspace_field").all(), raw.prepare("SELECT * FROM dispatch").all()])
    expect(dump).not.toContain("legacy plaintext")
  } finally { raw.close() }
})
