import { expect, it } from "vitest"
import { ROOM_HOLD_FACTOR, ROOM_UNATTENDED_TOKENS, USAGE_BUCKET_MS } from "@masp/shared"
import { fixture } from "./subspace-fixture.js"

// LLD 14 §13.4 (owner, 2026-11-23): `approved`, typed by the user in the thread of the Agent that owns a continuous room, lets that
// room continue when a member is held at twice the budget: another full allowance, the held messages may wake, one ledger event.
it("continues only the owner's held continuous rooms, with a new allowance, and records it", () => {
  const f = fixture()
  try {
    const room = f.open()
    f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "continuous" })
    const attended = f.open()
    // Nothing held: nothing continues and nothing is written.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [] })
    const bucket = Math.floor(1_800_000_000_000 / USAGE_BUCKET_MS) * USAGE_BUCKET_MS
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS * ROOM_HOLD_FACTOR })
    const held = f.rooms.say(room, { agent_id: f.a, text: "held" })
    const pending = () => f.dispatch.pending({ agent_id: f.b }).find(d => d.ref === held.message_id)!
    expect(pending().wake).toBe(false)
    // A member's `approved`, not the owner's, continues nothing.
    expect(f.rooms.continueHeld(f.b)).toEqual({ continued: [] })
    expect(f.rooms.continueHeld(f.c)).toEqual({ continued: [] })
    const events = () => f.events().filter(e => e.type === "subspace.budget_approved")
    expect(events()).toEqual([])
    // The owner's: the continuous room continues (the attended one is not a continuous room), and the held message may wake.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [{ subspace_id: room, purpose: "Review" }] })
    expect(events()).toEqual([expect.objectContaining({ actor: f.a, subject_id: room, payload: { held: [f.b] } })])
    expect(JSON.stringify(events())).not.toContain(attended)
    expect(pending().wake).toBeUndefined()
    expect(f.repo.getRoomPace(room)!.budget_approved_at).toBe(1_800_000_000_000)
    // Approving again while nothing is held changes nothing; a later pace write keeps the approval.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [] })
    f.repo.putRoomPace(room, { quiet: 1, paused_at: null })
    expect(f.repo.getRoomPace(room)!.budget_approved_at).toBe(1_800_000_000_000)
    // The new allowance is twice the budget again, counted from the next bucket.
    f.tick(USAGE_BUCKET_MS)
    f.repo.addUsageCondition({ agent_id: f.b, bucket: bucket + USAGE_BUCKET_MS, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS * ROOM_HOLD_FACTOR - 1 })
    expect(f.dispatch.budgetHeld(room, f.b)).toBe(false)
    f.repo.addUsageCondition({ agent_id: f.b, bucket: bucket + USAGE_BUCKET_MS, condition: "room", requests: 1, tokens: 1 })
    expect(f.dispatch.budgetHeld(room, f.b)).toBe(true)
    expect(f.dispatch.roomBudgetOf(f.b)).toEqual([{ subspace_id: room, purpose: "Review", owner_handle: "@owner-agent", approvedAt: 1_800_000_000_000 }])
  } finally { f.repo.close() }
})
