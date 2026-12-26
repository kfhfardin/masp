import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryError, LibraryService } from "../src/services/library.js"
import { RegistryService } from "../src/services/registry.js"
import { textOverlap } from "../src/services/libraryParse.js"

// LibraryService.claimConflict (LLD 17 §9.2), with the marking of two rules, the settlement and the owner's settle: a
// conflict of equal standing goes to one asker at a time, and the answer holds until its settlement is blocked.
const NPM = "In this space install every dependency with npm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const PNPM = "In this space install every dependency with pnpm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const rule = (path: string, body: string, front = 'when:\n  commands: ["* install*"]') => { const out = library.addRule({ scope: "space", space_key: "c:/app", path, text: `---\ntitle: ${path}\n${front}\n---\n${body}\n` }); if (out.outcome === "refused") throw new Error(out.reason); return out.rule_id }
  const events = () => repo.listEvents({ since: 0, limit: 200 }).map((e) => e.type).filter((type) => type.startsWith("conflict."))
  return { repo, library, rule, events, t }
}

it("measures how much two texts share by their three-word shingles", () => {
  expect(textOverlap(NPM, PNPM)).toBeGreaterThanOrEqual(0.8)
  expect(textOverlap(NPM, NPM)).toBe(1)
  expect(textOverlap(NPM, "Never force-push a shared branch.")).toBe(0)
  expect(textOverlap("", NPM)).toBe(0)
})

it("marks two rules that say nearly the same in nearly the same words, and not two rules that only apply to the same action", () => {
  const { library, rule, events } = setup()
  rule("tools/use-npm", NPM)
  rule("tools/audit", "Run the audit after every install and fix what it reports before you go on.")
  expect(library.conflictsView()).toEqual([])
  rule("tools/use-pnpm", PNPM)
  expect(library.conflictsView()).toMatchObject([{ kind: "rules", found: "marked", state: "open", asker: null, settlement: null }])
  expect([library.conflictsView()[0]!.a, library.conflictsView()[0]!.b].sort()).toEqual(["rules/tools/use-npm", "rules/tools/use-pnpm"])
  expect(library.keyTable("c:/app").conflicts).toHaveLength(1)
  expect(library.keyTable("c:/other").conflicts).toEqual([])
  expect(events()).toEqual(["conflict.found"])
})

it("gives a conflict to one asker at a time, and to the next one once half an hour has passed", () => {
  const { repo, library, rule, t } = setup()
  rule("tools/use-npm", NPM); rule("tools/use-pnpm", PNPM)
  const id = library.conflictsView()[0]!.id
  const registry = new RegistryService(repo, new Ledger(repo), () => t.now, 600_000)
  const agent = (id: string, handle: string) => registry.register({ platform: "claude-code", host_session_id: id, handle, directory: "c:/app", host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id }).body.agent_id
  const A = agent("ses-a", "@claude-aaaa"), B = agent("ses-b", "@claude-bbbb")
  expect(library.claimConflict(id, A)).toEqual({ asker: null })
  expect(library.claimConflict(id, A)).toEqual({ asker: null })
  expect(library.claimConflict(id, B)).toEqual({ asker: "@claude-aaaa" })
  expect(library.conflictsView()[0]).toMatchObject({ state: "asking", asker: "@claude-aaaa" })
  t.now += 31 * 60_000
  expect(library.claimConflict(id, B)).toEqual({ asker: null })
  expect(library.conflictsView()[0]).toMatchObject({ asker: "@claude-bbbb" })
  expect(library.claimConflict("cfl_none", A)).toBeUndefined()
})

it("settles the pair when a settlement naming both is confirmed, and opens it again when that settlement is blocked", () => {
  const { library, rule, events } = setup()
  rule("tools/use-npm", NPM); rule("tools/use-pnpm", PNPM)
  const settlement = library.proposeRule({ scope: "space", space_key: "c:/app", path: "settled/package-manager", text: "---\ntitle: Package manager\nsettles: [rules/tools/use-npm, rules/tools/use-pnpm]\nholds: rules/tools/use-pnpm\n---\nIn this space use pnpm. (Settled by the user.)\n" })
  if (settlement.outcome !== "proposed") throw new Error("setup")
  // A proposal settles nothing; confirmed with the Agent that carried the answer, it does.
  expect(library.conflictsView()[0]).toMatchObject({ state: "open" })
  library.confirmRule(settlement.rule_id, { carried_by: "agt_a" })
  expect(library.conflictsView()[0]).toMatchObject({ state: "settled", settlement: "rules/settled/package-manager" })
  expect(library.keyTable("c:/app").conflicts).toEqual([])
  expect(library.keyTable("c:/app").rules.find((r) => r.path === "rules/settled/package-manager")).toMatchObject({ settles: ["rules/tools/use-npm", "rules/tools/use-pnpm"], holds: "rules/tools/use-pnpm", when: null })
  expect(library.claimConflict(library.conflictsView()[0]!.id, "agt_b")).toBeUndefined()
  // The owner blocks the settlement: the conflict is open again. Let back, it is settled again.
  library.setRuleState(settlement.rule_id, "blocked")
  expect(library.conflictsView()[0]).toMatchObject({ state: "open", asker: null })
  expect(library.keyTable("c:/app").conflicts).toHaveLength(1)
  library.setRuleState(settlement.rule_id, "active")
  expect(library.conflictsView()[0]).toMatchObject({ state: "settled" })
  expect(events()).toEqual(["conflict.found", "conflict.settled", "conflict.reopened", "conflict.settled"])
})

it("lets a settlement name only rules that are in MASP, records a pair no check had marked, and lets the owner settle before any Agent asks", () => {
  const { library, rule } = setup()
  rule("style/tabs", "Indent with tabs.", "when: always"); rule("style/spaces", "Indent with two spaces.", "when: always")
  expect(library.conflictsView()).toEqual([])
  const early = library.proposeRule({ scope: "space", space_key: "c:/app", path: "settled/indent", text: "---\ntitle: Indent\nsettles: [rules/style/tabs, rules/style/none]\n---\nUse tabs.\n" })
  if (early.outcome !== "proposed") throw new Error("setup")
  expect(() => library.confirmRule(early.rule_id)).toThrow("it settles what MASP does not hold: rules/style/none")
  // An Agent met the two and asked: the settlement records the pair as met, already settled.
  const met = library.proposeRule({ scope: "space", space_key: "c:/app", path: "settled/indent", text: "---\ntitle: Indent\nsettles: [rules/style/tabs, rules/style/spaces]\nholds: rules/style/tabs\n---\nUse tabs.\n" })
  if (met.outcome !== "proposed") throw new Error("setup")
  library.confirmRule(met.rule_id, { carried_by: "agt_a" })
  expect(library.conflictsView()).toMatchObject([{ found: "met", state: "settled", settlement: "rules/settled/indent" }])
  // The owner's own settle of a marked pair is a settlement rule, in force at once.
  rule("tools/use-npm", NPM); rule("tools/use-pnpm", PNPM)
  const open = library.conflictsView().find((c) => c.state === "open")!
  expect(() => library.settleConflict(open.id, { text: "x", holds: "rules/other" })).toThrow(LibraryError)
  const out = library.settleConflict(open.id, { text: "Use pnpm here.", holds: "rules/tools/use-pnpm" })
  expect(library.conflictsView().find((c) => c.id === open.id)).toMatchObject({ state: "settled", settlement: out.path })
  expect(library.rulesFor("c:/app").find((r) => r.path === out.path)).toMatchObject({ text: "Use pnpm here.", holds: "rules/tools/use-pnpm" })
})
