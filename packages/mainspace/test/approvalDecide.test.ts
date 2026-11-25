import { expect, it } from "vitest"
import type { ApprovalRequired } from "@masp/shared"
import { approvalsFixture } from "./approval-fixture.js"

it("denial, expiry, stale context and retries cannot cause extra side effects", () => {
  const f = approvalsFixture()
  try {
    // LLD 14 §3: opening needs no form; a secret is the form-backed action here.
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Review", members: [] }) as { subspace_id: string }).subspace_id
    const input = { subspace_id: room, name: "first", value: "v1", for: "*", idempotency_key: "once" }
    const p = f.approvals.command(f.actor(f.a), "masp_secret_put", input) as ApprovalRequired
    f.approvals.decide(f.actor(f.a), p.approval_id, "deny", "opencode.permission")
    expect(f.approvals.command(f.actor(f.a), "masp_secret_put", input)).toMatchObject({ status: "denied" })
    expect(f.repo.listSecrets(room)).toEqual([])
    const q = f.approvals.command(f.actor(f.a), "masp_secret_put", { ...input, idempotency_key: "new" }) as ApprovalRequired
    f.advance(600001)
    expect(f.approve(f.a, q.approval_id).status).not.toBe("executed")
    const r = f.approvals.command(f.actor(f.a), "masp_secret_put", { ...input, idempotency_key: "third" }) as ApprovalRequired
    f.approve(f.a, r.approval_id); f.approve(f.a, r.approval_id)
    expect(f.repo.listSecrets(room)).toHaveLength(1)
    const pending = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "token", value: "hidden-value", for: "*" }) as ApprovalRequired
    expect(JSON.stringify(f.approvals.preview(f.actor(f.a), pending.approval_id))).not.toContain("hidden-value")
    expect(JSON.stringify(f.events())).not.toContain("hidden-value")
    f.rooms.close(room, f.a)
    expect(f.approve(f.a, pending.approval_id).status).toBe("stale")
    expect(f.repo.listSecrets(room)).toHaveLength(1)
  } finally { f.repo.close() }
})

it("returns an approved secret only once to its bound session and retains no plaintext proposal", () => {
  const f = approvalsFixture()
  try {
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Secret handoff", members: [f.b] }) as { subspace_id: string }).subspace_id
    f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })
    const put = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "token", value: "synthetic-once", for: f.b }) as ApprovalRequired
    expect(f.repo.getApproval(put.approval_id)!.payload.toString()).not.toContain("synthetic-once")
    f.approve(f.a, put.approval_id)
    const take = f.approvals.command(f.actor(f.b), "masp_secret_take", { subspace_id: room, name: "token" }) as ApprovalRequired
    f.approve(f.b, take.approval_id)
    expect(JSON.stringify(f.dispatch.pending({ agent_id: f.b }))).not.toContain("synthetic-once")
    expect(() => f.approvals.status(f.actor(f.a), take.approval_id)).toThrow("FORBIDDEN")
    expect(f.approvals.status(f.actor(f.b), take.approval_id).result).toMatchObject({ value: "synthetic-once" })
    expect(() => f.approvals.status(f.actor(f.b), take.approval_id)).toThrow("TAKEN")
    expect(JSON.stringify(f.events())).not.toContain("synthetic-once")
  } finally { f.repo.close() }
})

it("queues an outcome only once for its thread and consumes the notice with the direct result", () => {
  const f = approvalsFixture()
  try {
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Private draft" }) as { subspace_id: string }).subspace_id
    const p = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "draft_key", value: "unseen", for: "*" }) as ApprovalRequired
    f.approve(f.a, p.approval_id)
    f.approve(f.a, p.approval_id)
    const notices = f.dispatch.pending({ agent_id: f.a }).filter(d => d.ref === p.approval_id)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ kind: "system", subspace_id: null, state: "pending" })
    expect(notices[0]!.text).toContain("action has already completed")
    expect(notices[0]!.text).not.toContain("Private draft")
    expect(notices[0]!.text).not.toContain("unseen")
    expect(f.dispatch.pending({ agent_id: f.b })).toEqual([])
    expect(f.approvals.status(f.actor(f.a), p.approval_id).status).toBe("executed")
    expect(f.dispatch.pending({ agent_id: f.a }).some(d => d.ref === p.approval_id)).toBe(false)
    expect(f.dispatch.get(notices[0]!.dispatch_id)).toMatchObject({ delivered_via: "tool.approval" })
    const other = (f.approvals.command(f.actor(f.b), "masp_subspace_open", { purpose: "Declined" }) as { subspace_id: string }).subspace_id
    const denied = f.approvals.command(f.actor(f.b), "masp_secret_put", { subspace_id: other, name: "k", value: "v", for: "*" }) as ApprovalRequired
    f.approvals.decide(f.actor(f.b), denied.approval_id, "deny", "opencode.permission")
    expect(f.dispatch.pending({ agent_id: f.b })[0]!.text).toContain("Your user declined it")
  } finally { f.repo.close() }
})

it("goes stale when a named Agent changes its @handle or a vault secret is replaced while the user decides", () => {
  const f = approvalsFixture({ selfSpaces: true })
  try {
    // The prompt names agents by handle; a rename must not let the old answer apply to the renamed agent.
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Handle swap", members: [f.b] }) as { subspace_id: string }).subspace_id
    f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room })
    const share = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "k", value: "v", for: f.b }) as ApprovalRequired
    f.repo.describeAgent(f.b, { handle: "@someone-else" }, 2)
    expect(f.approve(f.a, share.approval_id).status).toBe("stale")
    expect(f.repo.listSecrets(room)).toEqual([])
    // A vault reveal is for the secret the user saw: a newer put retires it and the open prompt goes stale.
    f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: "self", name: "tok", value: "first" })
    const reveal = f.approvals.command(f.actor(f.a), "masp_secret_take", { subspace_id: "self", name: "tok" }) as ApprovalRequired
    f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: "self", name: "tok", value: "second" })
    expect(f.approve(f.a, reveal.approval_id).status).toBe("stale")
  } finally { f.repo.close() }
})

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
