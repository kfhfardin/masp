import { createHash } from "node:crypto"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import type { Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"

export interface SealReport {
  sealed: { table: string; sealed: number }[]
  observers_ended: number
  messages_verified: number
  mismatches: string[]
  plaintext_left: number
}

const hash = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex")

// LLD 09 §15.6, steps 3–5: end the MainSpace owner's observer memberships, seal legacy plaintext room content in
// batched transactions with their ledger events, then verify every message against the hash its ledger event
// recorded when it was written. Idempotent: sealed values and ended memberships are skipped on a rerun.
export function sealExistingRooms(repo: Repository, ledger: Ledger, now: () => number = Date.now, batch = 500): SealReport {
  let observersEnded = 0
  const rooms = [...repo.listSubspaces({ limit: 1_000_000 })]
  for (const room of rooms) {
    repo.transaction(() => {
      const observer = repo.getMember(room.id, LOCAL_PRINCIPAL_ID)
      if (!observer || observer.ended_at !== null) return
      const at = now()
      if (!repo.endMember(room.id, LOCAL_PRINCIPAL_ID, at, LOCAL_PRINCIPAL_ID, "confidentiality_migration", repo.nextMessageSeq(room.id) - 1)) return
      ledger.append({ type: "subspace.member_ended", actor: LOCAL_PRINCIPAL_ID, subject_kind: "subspace", subject_id: room.id, now: at, payload: { member: LOCAL_PRINCIPAL_ID, reason: "confidentiality_migration" } })
      observersEnded++
    })
  }

  const totals = new Map<string, number>()
  for (;;) {
    const done = repo.transaction(() => {
      const sealed = repo.sealPlaintext(batch)
      for (const s of sealed) {
        totals.set(s.table, (totals.get(s.table) ?? 0) + s.sealed)
        ledger.append({ type: "subspace.content_sealed", actor: LOCAL_PRINCIPAL_ID, subject_kind: "mainspace", subject_id: LOCAL_PRINCIPAL_ID, now: now(), payload: { table: s.table, rows: s.sealed } })
      }
      return sealed.length === 0
    })
    if (done) break
  }

  const expected = new Map<string, string>()
  for (let since = 0; ;) {
    const events = repo.listEvents({ since, limit: 1000, type: "subspace.message" })
    for (const e of events) if (typeof e.payload.message_id === "string" && typeof e.payload.text_hash === "string") expected.set(e.payload.message_id, e.payload.text_hash)
    if (events.length < 1000) break
    since = events[events.length - 1]!.seq
  }
  let verified = 0
  const mismatches: string[] = []
  for (const room of rooms) {
    for (const m of repo.listMessages(room.id, 0, Number.MAX_SAFE_INTEGER)) {
      const want = expected.get(m.id)
      if (!want) continue
      if (hash(m.text) === want) verified++
      else mismatches.push(m.id)
    }
  }
  return { sealed: [...totals].map(([table, sealed]) => ({ table, sealed })), observers_ended: observersEnded, messages_verified: verified, mismatches, plaintext_left: repo.countPlaintext() }
}
