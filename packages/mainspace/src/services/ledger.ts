import { eventID } from "@masp/shared"
import { sha256hex } from "../crypto.js"
import type { EventRow, Repository } from "../db/repository.js"

export interface AppendInput {
  type: string
  actor: string
  subject_kind: string
  subject_id: string
  payload: Record<string, unknown>
  now: number
}

export class Ledger {
  constructor(private readonly repo: Repository) {}

  append(input: AppendInput): EventRow {
    const payload = input.payload
    return this.repo.appendEvent({
      id: eventID(),
      type: input.type,
      actor: input.actor,
      subject_kind: input.subject_kind,
      subject_id: input.subject_id,
      payload,
      payload_hash: "sha256:" + sha256hex(JSON.stringify(payload)),
      created_at: input.now,
    })
  }
}
