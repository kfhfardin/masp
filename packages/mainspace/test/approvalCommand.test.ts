import { expect, it } from "vitest"
import type { ApprovalRequired } from "@masp/shared"
import { approvalsFixture } from "./approval-fixture.js"

it("joins only after separate thread consent, then messages and fields run without per-message approvals", () => {
  const f = approvalsFixture()
  try {
    const proposal = f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Review", members: [f.b] }) as ApprovalRequired
    expect(proposal.status).toBe("approval_required")
    expect(f.approvals.status(f.actor(f.a))?.approval_id).toBe(proposal.approval_id)
    expect(f.approvals.status(f.actor(f.b))).toBeUndefined()
    const prompt = f.approvals.preview(f.actor(f.a), proposal.approval_id).prompt
    expect(prompt).toContain('create "Review"')
    expect(prompt).not.toContain(proposal.approval_id)
    expect(f.rooms.list(f.a, "all", "all")).toEqual([])
    f.approve(f.a, proposal.approval_id)
    const room = f.rooms.list(f.a, "mine", "all")[0]!.subspace_id
    expect(f.repo.getMember(room, f.b)).toBeUndefined()
    expect(f.dispatch.pending({ agent_id: f.b })[0]!.kind).toBe("invitation")
    const join = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    expect(() => f.approve(f.a, join.approval_id)).toThrow("FORBIDDEN")
    f.approve(f.b, join.approval_id)
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    const count = f.repo.listApprovals("prn_local").length
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })).toMatchObject({ subspace_id: room })
    f.advance(86_400_000)
    expect(f.approvals.command(f.actor(f.b), "masp_subspace_say", { subspace_id: room, text: "hello" })).toEqual({ message_id: expect.any(String), subspace_id: room, seq: expect.any(Number), kind: "say", created_at: expect.any(Number), delivery: [expect.objectContaining({ to: expect.any(String), state: expect.any(String) })] })   // a receipt: the text is not sent back; where it went for the one other member
    expect(f.approvals.command(f.actor(f.b), "masp_field_set", { subspace_id: room, name: "status", type: "text", value: "ready" })).toMatchObject({ value: "ready" })
    expect(f.repo.listApprovals("prn_local")).toHaveLength(count)
    expect(f.approvals.command(f.actor(f.b), "masp_secret_put", { subspace_id: room, name: "token", value: "synthetic", for: f.a })).toMatchObject({ status: "approval_required" })
    expect(f.repo.listSecrets(room)).toEqual([])
    f.approvals.command(f.actor(f.b), "masp_subspace_leave", { subspace_id: room })
    expect(() => f.approvals.command(f.actor(f.b), "masp_subspace_say", { subspace_id: room, text: "not joined" })).toThrow("NOT_MEMBER")
    const invite = f.approvals.command(f.actor(f.a), "masp_subspace_invite", { subspace_id: room, agent: f.b }) as ApprovalRequired
    f.approve(f.a, invite.approval_id)
    const rejoin = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    expect(rejoin.status).toBe("approval_required")
    expect(f.repo.getMember(room, f.b)!.ended_at).not.toBeNull()
    f.approve(f.b, rejoin.approval_id)
    expect(f.repo.getMember(room, f.b)!.generation).toBe(2)
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
  } finally { f.repo.close() }
})

it("retains legacy membership while withholding reads and delivery until consent", () => {
  const f = approvalsFixture()
  try {
    const room = f.open()
    expect(f.repo.getMember(room, f.b)!.ended_at).toBeNull()
    expect(f.dispatch.pending({ agent_id: f.b })).toEqual([])
    expect(() => f.rooms.read(room, f.b)).toThrow("USER_APPROVAL_REQUIRED")
    const p = f.approvals.command(f.actor(f.b), "masp_subspace_read", { subspace_id: room }) as ApprovalRequired
    f.approve(f.b, p.approval_id)
    expect(f.rooms.read(room, f.b).messages).not.toHaveLength(0)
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
