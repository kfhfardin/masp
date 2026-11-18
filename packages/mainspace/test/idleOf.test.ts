import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type UsageSample } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { UsageService } from "../src/services/usage.js"

// UsageService.idleOf (LLD 13 §5): the idle plan's inputs, from recorded requests only.
let now = 1_800_000_000_000

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 600_000)
  const usage = new UsageService(repo, ledger, () => now)
  const id = registry.register({ platform: "opencode", host_session_id: "s1", handle: "@opencode-s1", directory: "C:/src/app", host_version: "2", host_created_at: now - 10 * 3_600_000, host_updated_at: now, origin: "live", idempotency_key: "s1" }).body.agent_id
  const sample = (at: number, over: Partial<UsageSample> = {}): UsageSample => ({ at, provider: "anthropic", model: "claude-opus-5-5", input: 0, cache_write: 1000, cache_read: 300_000, output: 500, reasoning: 0, kind: "turn", ...over })
  let cursor = 0
  const report = (...samples: UsageSample[]) => { usage.record(repo.getAgent(id)!, { cursor, next: cursor + 1, samples }); cursor++ }
  return { repo, usage, id, sample, report, ledger, agent: () => repo.getAgent(id)! }
}

it("counts returns inside the warm window and after it, and MASP's own requests apart as added tokens", () => {
  const { usage, sample, report, agent } = setup()
  const t = now - 5 * 3_600_000
  // A pause of 6 minutes (a return inside the ten-minute window), then one of 20 minutes (late), then a 1-minute step (no pause).
  report(sample(t), sample(t + 6 * 60_000), sample(t + 26 * 60_000), sample(t + 27 * 60_000))
  // A keep-alive and a close-out MASP caused: counted, never judged as the Agent's own work.
  report(sample(t + 31 * 60_000, { kind: "keepalive" }), sample(t + 35 * 60_000, { kind: "closeout" }))
  const i = usage.idleOf(agent())
  expect([i.returns, i.late]).toEqual([1, 1])
  expect(i.added).toBe(2 * 301_500)
  expect(i.consumed).toBe(6 * 301_500)
  expect(i.last_kind).toBe("closeout")
  expect(i.context).toBe(301_000)
  expect(i.settings).toEqual({ window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, checkpoint: true, budget_pct: 1 })
  // The Agent's next own request makes it eligible again.
  report(sample(t + 60 * 60_000))
  expect(usage.idleOf(agent()).last_kind).toBe("turn")
})

it("records an idle action in the ledger with its outcome and no content", () => {
  const { usage, agent, repo, id } = setup()
  usage.idleAction(agent(), { action: "closeout", outcome: "failed", reason: "not_saved" })
  const events = repo.listEvents({ since: 0, limit: 100, type: "agent.closed_out", subject_id: id })
  expect(events.map(e => [e.actor, e.payload])).toEqual([["system", { outcome: "failed", reason: "not_saved" }]])
})
