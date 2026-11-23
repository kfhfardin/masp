import { expect, it } from "vitest"
import type { ApprovalRequired } from "@masp/shared"
import { approvalsFixture } from "./approval-fixture.js"

it("opens, invites, joins and answers at once with no form; only secrets confirm", () => {
  const f = approvalsFixture()
  try {
    // Owner decisions 2026-11-17 and 2026-11-23 (LLD 14 §4.8): neither the agent that asks nor the agent that joins needs a form.
    const opened = f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Review", members: [f.b], idempotency_key: "o1" }) as { subspace_id: string }
    const room = opened.subspace_id
    expect(room).toMatch(/^sub_/)
    expect(f.repo.listApprovals("prn_local")).toEqual([])
    expect(f.approvals.hasConsent(room, f.a)).toBe(true)
    expect(f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Review", members: [f.b], idempotency_key: "o1" })).toMatchObject({ subspace_id: room })
    expect(f.rooms.list(f.a, "all", "all")).toHaveLength(1)                   // a retried open is the same room
    expect(f.dispatch.pending({ agent_id: f.b }).filter(d => d.kind === "invitation")).toHaveLength(1)
    expect(f.repo.getMember(room, f.b)).toBeUndefined()
    expect(f.dispatch.pending({ agent_id: f.b })[0]!.kind).toBe("invitation")
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })).toMatchObject({ subspace_id: room })
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    expect((f.repo as unknown as { db: { prepare(sql: string): { get(...a: unknown[]): unknown } } }).db.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(room, f.b)).toEqual({ basis: "standing" })
    expect(f.repo.listApprovals("prn_local")).toEqual([])
    const count = 0
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })).toMatchObject({ subspace_id: room })
    f.advance(86_400_000)
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_say", { subspace_id: room, text: "hello" })).toEqual({ message_id: expect.any(String), subspace_id: room, seq: expect.any(Number), kind: "say", created_at: expect.any(Number), delivery: [expect.objectContaining({ to: expect.any(String), state: expect.any(String) })] })   // a receipt: the text is not sent back; where it went for the one other member
    expect(f.approvals.command(f.actor(f.b), "masp_field_set", { subspace_id: room, name: "status", type: "text", value: "ready" })).toMatchObject({ value: "ready" })
    expect(f.repo.listApprovals("prn_local")).toHaveLength(count)
    expect(f.approvals.command(f.actor(f.b), "masp_secret_put", { subspace_id: room, name: "token", value: "synthetic", for: f.a })).toMatchObject({ status: "approval_required" })
    expect(f.repo.listSecrets(room)).toEqual([])
    f.approvals.command(f.actor(f.b), "masp_subspace_leave", { subspace_id: room })
    expect(() => f.approvals.command(f.actor(f.b), "masp_subspace_say", { subspace_id: room, text: "not joined" })).toThrow("NOT_MEMBER")
    expect(() => f.approvals.command(f.actor(f.b), "masp_subspace_invite", { subspace_id: room, agent: f.b })).toThrow()
    expect(f.approvals.command(f.actor(f.a), "masp_subspace_invite", { subspace_id: room, agent: f.b })).toMatchObject({ agent_id: f.b, state: "pending" })
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })).toMatchObject({ subspace_id: room })
    expect(f.repo.getMember(room, f.b)!.generation).toBe(2)
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    // Declining needs no form either: the invitation is answered and goes away.
    const c = f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Second", members: [f.b] }) as { subspace_id: string }
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_decline", { subspace_id: c.subspace_id, note: "busy" })).toMatchObject({ state: "declined" })
    expect(f.repo.findPendingInvitation(c.subspace_id, f.b)).toBeUndefined()
    expect(f.approvals.command(f.actor(f.a), "masp_subspace_close", { subspace_id: c.subspace_id })).toMatchObject({ state: "closed" })
    expect(f.repo.listApprovals("prn_local").filter(r => r.action !== "masp_secret_put")).toEqual([])
  } finally { f.repo.close() }
})

it("an approved request joins the requester at once with basis requester; the owner's answer needs no form", () => {
  const f = approvalsFixture()
  try {
    // LLD 14 §3 (owner, 2026-11-22): only the Agent asked to join needs its user; the Agent that asked is not asked again.
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Open door" }) as { subspace_id: string }).subspace_id
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_request", { subspace_id: room, note: "can I help" })).toMatchObject({ state: "pending" })
    expect(() => f.approvals.command(f.actor(f.b), "masp_subspace_approve", { subspace_id: room, agent: f.b })).toThrow()
    expect(f.approvals.command(f.actor(f.a), "masp_subspace_approve", { subspace_id: room, agent: f.b })).toMatchObject({ state: "approved" })
    expect(f.repo.getMember(room, f.b)).toMatchObject({ ended_at: null })
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    expect(f.repo.findPendingInvitation(room, f.b)).toBeUndefined()
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_say", { subspace_id: room, text: "joined" })).toMatchObject({ kind: "say" })
    expect(f.repo.listApprovals("prn_local")).toEqual([])
    f.approvals.command(f.actor(f.a), "masp_subspace_close", { subspace_id: room })
    expect(() => f.approvals.command(f.actor(f.a), "masp_subspace_invite", { subspace_id: room, agent: f.b })).toThrow("CLOSED")
  } finally { f.repo.close() }
})

it("retains legacy membership, withholding delivery until the member's first call records its consent", () => {
  const f = approvalsFixture()
  try {
    const room = f.open()
    expect(f.repo.getMember(room, f.b)!.ended_at).toBeNull()
    expect(f.dispatch.pending({ agent_id: f.b })).toEqual([])
    expect(() => f.rooms.read(room, f.b)).toThrow("USER_APPROVAL_REQUIRED")
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_read", { subspace_id: room })).toMatchObject({ messages: [expect.anything()] })
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    expect(f.repo.listApprovals("prn_local")).toEqual([])
  } finally { f.repo.close() }
})

it("resolves \"self\" to the caller's self-space: notes and vault puts without prompts, every reveal confirmed", () => {
  const f = approvalsFixture({ selfSpaces: true })
  try {
    const before = f.repo.listApprovals("prn_local").length
    expect(f.approvals.command(f.actor(f.a), "masp_subspace_say", { subspace_id: "self", text: "remember the port is 8790" })).toMatchObject({ kind: "say", seq: expect.any(Number) })
    expect(f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: "self", name: "token", value: "synthetic" })).toMatchObject({ state: "stored" })
    expect(f.repo.listApprovals("prn_local")).toHaveLength(before)
    const own = f.repo.findSelfSubspace(f.a)!.id
    expect(() => f.approvals.command(f.actor(f.b), "masp_subspace_read", { subspace_id: own })).toThrow("NOT_FOUND")
    expect(() => f.approvals.command(f.actor(f.a), "masp_subspace_invite", { subspace_id: "self", agent: f.b })).toThrow("SELF_SPACE_PRIVATE")
    for (const round of [1, 2]) {
      const reveal = f.approvals.command(f.actor(f.a), "masp_secret_take", { subspace_id: "self", name: "token" }) as ApprovalRequired
      expect(reveal.status).toBe("approval_required")
      const prompt = f.approvals.preview(f.actor(f.a), reveal.approval_id).prompt
      expect(prompt).toContain("private vault")
      expect(prompt).not.toContain("synthetic")
      f.approve(f.a, reveal.approval_id)
      expect(f.approvals.status(f.actor(f.a), reveal.approval_id).result).toEqual({ name: "token", value: "synthetic" })
      expect(round).toBeGreaterThan(0)
    }
  } finally { f.repo.close() }
})
