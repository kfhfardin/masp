import { fixture } from "./subspace-fixture.js"
import { AuthService, type Identity } from "../src/services/auth.js"
import { ApprovalService } from "../src/services/approval.js"
import { Ledger } from "../src/services/ledger.js"

export function approvalsFixture(opts: { selfSpaces?: boolean } = {}) {
  const f = fixture(undefined, opts)
  let now = 1_900_000_000_000
  const auth = new AuthService(f.repo, "owner-secret", { opencode: "oc-secret", "claude-code": "cc-secret", codex: "cx-secret" }, () => now)
  const approvals = new ApprovalService(f.repo, f.rooms, new Ledger(f.repo), f.key, auth, f.dispatch, () => now)
  f.dispatch.requireConsent((room, agent) => approvals.hasConsent(room, agent))
  const actor = (id: string): Extract<Identity, { kind: "agent" }> => {
    const a = f.repo.getAgent(id)!
    return { kind: "agent", agentID: id, principalID: a.principal_id, sessionID: a.host_session_id }
  }
  const approve = (agent: string, id: string) => approvals.decide(actor(agent), id, "approve_once", "opencode.permission")
  return { ...f, auth, approvals, actor, approve, advance: (ms: number) => { now += ms } }
}
