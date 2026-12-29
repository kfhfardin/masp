import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"

// LibraryService.report (LLD 17 §7.8): what an Agent reports on the skills of its task, kept as sent with its event, and
// the revision its asked-for update made.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const agent = "agt_report"
  repo.insertAgent({ id: agent, principal_id: LOCAL_PRINCIPAL_ID, parent_agent_id: null, kind: "thread", platform: "claude-code", host_session_id: agent, host_parent_session_id: null, handle: "@claude-0001", title: null, directory: "c:/app", project_id: null, model_provider: null, model_id: null, host_version: "2", agent_key_hash: "0".repeat(64), origin: "live", presence: "online", created_at: 1, host_created_at: 1, host_updated_at: 1, last_seen: 1, first_online_at: 1 })
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const text = (step: string) => `---\nname: release-npm\ndescription: About release-npm.\nmasp:\n  path: release/npm\n---\n# Release to npm\n\n## Publishing\n${step}\n`
  library.commitSkill({ scope: "space", space_key: "c:/app", text: text("Run the dry run, then publish.") })
  return { repo, library, agent, text }
}

it("keeps a report as sent, under the skill's own path, with its ledger event", () => {
  const { repo, library, agent } = setup()
  const kept = library.report(agent, "c:/app", "claude-code", null, { skills: [{ skill: "skills/release/npm/publishing", read: true, used: "part", why: "The dry run step does not say which registry.", update: "needed", evidence: "npm publish --dry-run printed the default registry" }], new_skill: "Releasing to a private registry" })
  expect(kept).toMatchObject({ skills: ["skills/release/npm"], updates: ["skills/release/npm"], new_skill: true })
  expect(repo.listSkillReports({ limit: 10 })).toMatchObject([{ skill_path: "skills/release/npm", read: 1, used: "part", update_needed: 1, evidence: "npm publish --dry-run printed the default registry", revision_id: null }])
  expect(repo.skillReportCounts()).toMatchObject([{ skill_path: "skills/release/npm", reports: 1, read: 1, used: 0, part: 1, update_needed: 1, updated: 0 }])
})

it("links the revision its author wrote after asking for the update", () => {
  const { repo, library, agent, text } = setup()
  library.report(agent, "c:/app", "claude-code", null, { skills: [{ skill: "skills/release/npm", read: true, used: "part", why: "No registry named.", update: "needed", evidence: "the dry run used the default registry" }] })
  library.commitSkill({ scope: "space", space_key: "c:/app", text: text("Run the dry run against the registry in .npmrc, then publish."), author_agent: agent })
  const [row] = repo.listSkillReports({ skill_path: "skills/release/npm", limit: 10 })
  expect(row!.revision_id).toMatch(/^srv_/)
  expect(repo.skillReportCounts()[0]).toMatchObject({ updated: 1 })
})

it("refuses a report whose text looks like a key, and keeps nothing", () => {
  const { repo, library, agent } = setup()
  expect(library.report(agent, "c:/app", "claude-code", null, { skills: [{ skill: "skills/release/npm", read: true, used: "yes", why: "Followed with ghp_abcdefghijklmnopqrstuvwxyz0123", update: "not_needed" }] })).toEqual({ error: "SECRET_IN_REPORT" })
  expect(repo.listSkillReports({ limit: 10 })).toEqual([])
})
