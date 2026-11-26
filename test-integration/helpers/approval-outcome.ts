// LLD 14 §4.9 (owner, 2026-11-25): no tool creates an approval any more; prepare/decide, the typed codes and
// masp_approval_status remain only to finish an approval created before the upgrade. These fixtures stand in for that:
// `prepareLegacy` writes the pending approval an older MainSpace would have created for a secret, and `recordOutcome`
// simulates a committed native decision whose calling tool did not collect the response (I35 durable delivery).
import type { ApprovalRequired, ApprovalView, SubspaceToolName } from "@masp/shared"
import { SqliteRepository } from "../../packages/mainspace/src/db/sqlite.js"
import { Ledger } from "../../packages/mainspace/src/services/ledger.js"
import { DispatchService } from "../../packages/mainspace/src/services/dispatch.js"
import { SubspaceService } from "../../packages/mainspace/src/services/subspace.js"
import { ApprovalService } from "../../packages/mainspace/src/services/approval.js"
import { AuthService } from "../../packages/mainspace/src/services/auth.js"
import { lazySecretKey } from "../../packages/mainspace/src/services/secret.js"
import { join } from "node:path"
import { fixtureDataDir } from "./server.js"

function withApprovals<T>(base: string, agentID: string, run: (approvals: ApprovalService, actor: { kind: "agent"; agentID: string; sessionID: string; principalID: string }) => T): T {
  const dir = fixtureDataDir(base), repo = SqliteRepository.open(join(dir, "masp.db"))
  try {
    const ledger = new Ledger(repo), cipher = lazySecretKey(process.env, dir)
    const dispatch = new DispatchService(repo, ledger)
    const rooms = new SubspaceService(repo, ledger, dispatch, cipher)
    const approvals = new ApprovalService(repo, rooms, ledger, cipher, AuthService.load(repo, dir), dispatch)
    const row = repo.getAgent(agentID)!
    return run(approvals, { kind: "agent" as const, agentID, sessionID: row.host_session_id, principalID: row.principal_id })
  } finally { repo.close() }
}

export function prepareLegacy(base: string, agentID: string, action: "masp_secret_put" | "masp_secret_take", input: Record<string, unknown>): ApprovalRequired {
  const out = withApprovals(base, agentID, (approvals, actor) => approvals.prepare(actor, action as SubspaceToolName, input)) as ApprovalRequired | ApprovalView
  if (!("status" in out) || out.status !== "approval_required") throw new Error("Legacy approval fixture was not created: " + JSON.stringify(out))
  return out
}

export function recordOutcome(base: string, agentID: string, id: string, decision: "approve_once" | "deny", source: "opencode.permission" | "claude-code.elicitation" | "codex.elicitation", collect = false): void {
  withApprovals(base, agentID, (approvals, actor) => {
    approvals.decide(actor, id, decision, source)
    if (collect) approvals.status(actor, id)
  })
}
