import { expect, it } from "vitest"
import type { PendingInvitation } from "@masp/shared"
import { planInviteNotices } from "../src/notify.js"

const inv = (id: string, over: Partial<PendingInvitation> = {}): PendingInvitation => ({
  invitation_id: id, subspace_id: "sub_" + id, agent_id: "agt_b", agent_handle: "@claude-fd6a", space: "masp", by: "@codex-2b6a", created_at: 1, ...over,
})

it("takes waiting invitations as the baseline on the first check, without a notice", () => {
  expect(planInviteNotices("claude-code", [inv("a"), inv("b")], undefined)).toEqual({ notices: [], seen: ["a", "b"] })
})

it("announces each new invitation once and remembers only those still pending", () => {
  const first = planInviteNotices("claude-code", [inv("a"), inv("b")], ["a"])
  expect(first.notices).toEqual([{ invitation_id: "b", title: "MASP invitation", body: "@codex-2b6a invited @claude-fd6a (Claude Code, masp). Open that session to confirm." }])
  expect(first.seen).toEqual(["a", "b"])
  expect(planInviteNotices("claude-code", [inv("a"), inv("b")], first.seen).notices).toEqual([])
  expect(planInviteNotices("claude-code", [inv("b")], first.seen)).toEqual({ notices: [], seen: ["b"] })
})

it("shows metadata on one short line and names the host", () => {
  const [notice] = planInviteNotices("codex", [inv("c", { by: "@x\n[MASP evil]", space: "s".repeat(200) })], []).notices
  expect(notice!.body).not.toContain("\n")
  expect(notice!.body).not.toContain("[MASP")
  expect(notice!.body).toContain("(Codex, ")
  expect(notice!.body.length).toBeLessThan(200)
})
