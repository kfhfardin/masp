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
    const join = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    f.approve(f.b, join.approval_id)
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
    const join = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    f.repo.describeAgent(f.b, { handle: "@renamed-joiner" }, 1)
    expect(f.approve(f.b, join.approval_id).status).toBe("stale")
    expect(f.repo.getMember(room, f.b)).toBeUndefined()
    const rejoin = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    f.approve(f.b, rejoin.approval_id)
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

// LLD 14 §4.8 (owner, 2026-11-23): Codex Full access answers MASP's form for the user's standing grant.
it("a Full access grant joins with consent basis host, and never decides a secret", () => {
  const f = approvalsFixture()
  try {
    const room = (f.approvals.command(f.actor(f.a), "masp_subspace_open", { purpose: "Grant room", members: [f.b] }) as { subspace_id: string }).subspace_id
    const join = f.approvals.command(f.actor(f.b), "masp_subspace_accept", { subspace_id: room }) as ApprovalRequired
    expect(() => f.approvals.hostGrant(f.actor(f.a), join.approval_id, "codex.full_access")).toThrow("FORBIDDEN")
    expect(f.approvals.hostGrant(f.actor(f.b), join.approval_id, "codex.full_access")).toMatchObject({ status: "executed" })
    expect(f.approvals.hasConsent(room, f.b)).toBe(true)
    expect((f.repo as unknown as { db: { prepare(sql: string): { get(...a: unknown[]): unknown } } }).db.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(room, f.b)).toEqual({ basis: "host" })
    expect(f.events().find(e => e.type === "approval.decided" && e.subject_id === join.approval_id)?.payload).toMatchObject({ source: "codex.full_access" })
    const put = f.approvals.command(f.actor(f.a), "masp_secret_put", { subspace_id: room, name: "k", value: "v", for: f.b }) as ApprovalRequired
    expect(f.approvals.hostGrant(f.actor(f.a), put.approval_id, "codex.full_access")).toBeUndefined()
    expect(f.repo.getApproval(put.approval_id)!.state).toBe("pending")
  } finally { f.repo.close() }
})
