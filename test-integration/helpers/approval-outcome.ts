// I35 simulates a committed native decision whose calling tool did not collect the response.
// The real native decision/identity path is exercised in I34; this fixture exercises durable delivery.
import { SqliteRepository } from "../../packages/mainspace/src/db/sqlite.js"
import { Ledger } from "../../packages/mainspace/src/services/ledger.js"
import { DispatchService } from "../../packages/mainspace/src/services/dispatch.js"
import { SubspaceService } from "../../packages/mainspace/src/services/subspace.js"
import { ApprovalService } from "../../packages/mainspace/src/services/approval.js"
import { AuthService } from "../../packages/mainspace/src/services/auth.js"
import { lazySecretKey } from "../../packages/mainspace/src/services/secret.js"
import { join } from "node:path"
import { fixtureDataDir } from "./server.js"

export function recordOutcome(base: string, agentID: string, id: string, decision: "approve_once" | "deny", source: "opencode.permission" | "claude-code.elicitation" | "codex.elicitation", collect = false): void {
  const dir = fixtureDataDir(base), repo = SqliteRepository.open(join(dir, "masp.db"))
  try {
    const ledger = new Ledger(repo), cipher = lazySecretKey(process.env, dir)
    const dispatch = new DispatchService(repo, ledger)
    const rooms = new SubspaceService(repo, ledger, dispatch, cipher)
    const approvals = new ApprovalService(repo, rooms, ledger, cipher, AuthService.load(repo, dir), dispatch)
    const row = repo.getAgent(agentID)!
    const actor = { kind: "agent" as const, agentID, sessionID: row.host_session_id, principalID: row.principal_id }
    approvals.decide(actor, id, decision, source)
    if (collect) approvals.status(actor, id)
  } finally { repo.close() }
}
