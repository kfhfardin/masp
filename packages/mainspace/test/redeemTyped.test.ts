import { expect, it } from "vitest"
import type { ApprovalRequired } from "@masp/shared"
import { approvalsFixture } from "./approval-fixture.js"

// LLD 14 §4.6 (owner Q16): the typed confirmation, for when the form cannot reach the human.
it("issues one code per pending secret, decides once by the human's typed answer; a join needs none", () => {
  const f = approvalsFixture()
  try {
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Typed room", members: [f.b, f.c] }) as { subspace_id: string }).subspace_id
    f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })
    f.approvals.command(f.actor(f.c), "masp_subspace_accept", { subspace_id: room })
    f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "key", value: "v", for: f.b })
    f.approve(f.a, f.repo.listApprovals("prn_local").at(-1)!.id)
    const join = f.approvals.command(f.actor(f.b), "masp_secret_take", { subspace_id: room, name: "key" }) as ApprovalRequired
    const issued = f.approvals.typedCode(f.actor(f.b), join.approval_id)!
    expect(issued.code).toMatch(/^[2-9A-HJKMNP-Z]{4}$/)
    expect(issued.prompt).toContain("@member-agent")
    expect(issued.expires_at).toBe(f.repo.getApproval(join.approval_id)!.expires_at)        // no longer than the proposal
    expect(f.approvals.typedCode(f.actor(f.b), join.approval_id)!.code).toBe(issued.code)    // the same open code again
    expect(() => f.approvals.typedCode(f.actor(f.c), join.approval_id)).toThrow("FORBIDDEN")
    // The notice shows each new code once, for its own platform only, and never says more than what it decides.
    const shown = f.approvals.codesToShow("opencode")
    expect(shown).toEqual([{ agent_id: f.b, agent_handle: expect.any(String), code: issued.code, prompt: issued.prompt, expires_at: issued.expires_at }])
    expect(f.approvals.codesToShow("opencode")).toEqual([])
    expect(f.approvals.codesToShow("codex")).toEqual([])
    // Another Agent's code, a wrong code or a used code decide nothing.
    expect(f.approvals.redeemTyped(f.actor(f.c), issued.code, "allow", "typed.opencode")).toEqual({ status: "unknown_code" })
    expect(f.approvals.redeemTyped(f.actor(f.b), "ZZZZ", "allow", "typed.opencode")).toEqual({ status: "unknown_code" })
    expect(f.repo.getApproval(join.approval_id)!.state).toBe("pending")
    expect(f.approvals.redeemTyped(f.actor(f.b), issued.code.toLowerCase(), "allow", "typed.opencode")).toMatchObject({ status: "executed" })
    expect(f.approvals.redeemTyped(f.actor(f.b), issued.code, "allow", "typed.opencode")).toEqual({ status: "unknown_code" })
    // A typed refusal denies; ordinary conversation never gets a code.
    const take = f.approvals.command(f.actor(f.c), "masp_secret_put", { subspace_id: room, name: "c", value: "v", for: f.a }) as ApprovalRequired
    const refusal = f.approvals.typedCode(f.actor(f.c), take.approval_id)!
    expect(f.approvals.redeemTyped(f.actor(f.c), refusal.code, "deny", "typed.opencode")).toMatchObject({ status: "denied" })
    expect(f.approvals.typedCode(f.actor(f.c), take.approval_id)).toBeUndefined()
    // An expired proposal takes its code with it.
    const put = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "k", value: "v", for: f.b }) as ApprovalRequired
    const late = f.approvals.typedCode(f.actor(f.a), put.approval_id)!
    f.advance(600_001)
    expect(f.approvals.redeemTyped(f.actor(f.a), late.code, "allow", "typed.opencode")).toEqual({ status: "unknown_code" })
    expect(f.repo.listSecrets(room).filter(x => x.name === "k")).toEqual([])
    expect(f.events().filter(e => e.type === "approval.code_issued")).toHaveLength(3)
    expect(JSON.stringify(f.events())).not.toContain(issued.code)
  } finally { f.repo.close() }
})
