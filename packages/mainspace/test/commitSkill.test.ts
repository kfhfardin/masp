import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService, type SkillOutcome } from "../src/services/library.js"
import { linkedFile } from "../src/services/libraryParse.js"

// LibraryService.commitSkill (LLD 17 §7.4, §7.7, §9.3, §9.5): a skill folder becomes one revision, all of it or none.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const events = () => repo.listEvents({ since: 0, limit: 200 }).filter((e) => e.subject_kind === "skill").map((e) => e.type)
  const rule = (path: string, scope: "space" | "all" = "space") => library.addRule({ scope, ...(scope === "space" ? { space_key: "c:/app" } : {}), path, text: `---\ntitle: ${path}\nwhen:\n  tasks: [release]\n---\nA rule.\n` })
  return { repo, library, events, rule }
}
const skill = (body: string, masp = "") => `---\nname: release-npm\ndescription: How a release is cut and published.\nmasp:\n  path: release/npm\n  keywords: [publish, tag]\n${masp}---\n${body}\n`
const first = ["# Release to npm", "Three steps.", "", "## Before you tag", "<!-- masp: when.commands [\"git tag v*\"]; required -->", "This follows `rule:release/owner-authorizes`.", "", "## Publishing", "Run the dry run, then publish. See [the checklist](references/checklist.md)."].join("\n")
const app = { scope: "space" as const, space_key: "c:/app" }
const files = [{ path: "references/checklist.md", text: "# Checklist\n\n## Versions\nBoth packages carry the same version.\n" }, { path: "scripts/pack.sh", text: "npm pack" }]
const ok = (out: SkillOutcome) => { if (out.outcome === "refused") throw new Error(out.reason); return out }

it("writes a folder as one revision: its sections, its reference file, what it cites and its search rows", () => {
  const { repo, library, events, rule } = setup()
  rule("release/owner-authorizes")
  const out = ok(library.commitSkill({ ...app, text: skill(first), files, author_agent: "agt_1" }))
  expect(out.outcome).toBe("current")
  expect(repo.skillSections(out.revision_id).map((s) => [s.path, s.file, s.required])).toEqual([
    ["", "SKILL.md", 0], ["before-you-tag", "SKILL.md", 1], ["publishing", "SKILL.md", 0], ["references/checklist/versions", "references/checklist.md", 0],
  ])
  expect(repo.citesFrom(out.revision_id).map((c) => [c.from_section, c.to_kind, c.to_path, c.state])).toEqual([
    ["before-you-tag", "rule", "release/owner-authorizes", "resolved"], ["publishing", "file", "references/checklist.md", "resolved"],
  ])
  expect(library.readSection("c:/app", "skills/release/npm/before-you-tag")?.section.text).toContain("This follows")
  expect(library.readSection("c:/other", "skills/release/npm/before-you-tag")).toBeUndefined()
  expect(library.searchLexical("c:/app", "which versions do the packages carry?")[0]).toMatchObject({ kind: "section", path: "skills/release/npm/references/checklist/versions" })
  expect(library.searchLexical("c:/app", "publishing a release").map((h) => h.path)).toContain("skills/release/npm/publishing")
  expect(library.searchLexical("c:/other", "publishing")).toEqual([])
  expect(events()).toEqual(["skill.shared"])
})

it("takes the same folder once, and serves only the new revision after a change", () => {
  const { library, events, rule } = setup()
  rule("release/owner-authorizes")
  const one = ok(library.commitSkill({ ...app, text: skill(first), files }))
  expect(library.commitSkill({ ...app, text: skill(first).replace(/\n/g, "\r\n"), files: [...files].reverse() })).toMatchObject({ outcome: "unchanged", revision_id: one.revision_id })
  const two = ok(library.commitSkill({ ...app, text: skill(`${first}\n\n## After publishing\nAnnounce it.`), files }))
  expect(two).toMatchObject({ outcome: "current" })
  expect(library.readSection("c:/app", "skills/release/npm/after-publishing")?.section.title).toBe("After publishing")
  expect(library.searchLexical("c:/app", "announce").map((h) => h.path)).toEqual(["skills/release/npm/after-publishing"])
  expect(library.searchLexical("c:/app", "dry run").filter((h) => h.kind === "section")).toHaveLength(1)
  expect(events()).toEqual(["skill.shared", "skill.revised"])
})

it("refuses a file that does not validate and stores nothing", () => {
  const { repo, library, events } = setup()
  expect(library.commitSkill({ ...app, text: "# No front matter" })).toMatchObject({ outcome: "refused" })
  expect(library.commitSkill({ ...app, text: skill("## A\nx\n"), files: [{ path: "a.md", text: "Text under a." }] })).toMatchObject({ outcome: "refused", reason: "two sections have the same place: \"a\"" })
  expect(repo.findSkill("space", "c:/app", "release-npm")).toBeUndefined()
  expect(events()).toEqual([])
})

it("keeps the current revision when a change would loosen the skill, and lets it through on the user's word", () => {
  const { library, events, rule } = setup()
  rule("release/owner-authorizes")
  rule("skills/check-before-change")
  const update = "  update: [\"rule:skills/check-before-change\"]\n"
  const one = ok(library.commitSkill({ ...app, text: skill(first, update), files }))
  const reason = (text: string) => { const out = library.commitSkill({ ...app, text, files }); return out.outcome === "failed" ? out.reason : out.outcome }
  expect(reason(skill(first))).toContain("drops an update rule: rule:skills/check-before-change")
  expect(reason(skill(first.replace("; required", ""), update))).toContain("drops the required mark of \"before-you-tag\"")
  expect(reason(skill(first.replace("This follows `rule:release/owner-authorizes`.", "Just tag it."), update))).toContain("drops the rule release/owner-authorizes")
  expect(reason(skill("# Release to npm\nGone.", update))).toContain("removes more than half")
  expect(library.readSection("c:/app", "skills/release/npm/before-you-tag")?.section.revision_id).toBe(one.revision_id)
  expect(library.commitSkill({ ...app, text: skill(first.replace("; required", ""), update), files, allow_loosening: true })).toMatchObject({ outcome: "current" })
  expect(events()).toEqual(["skill.shared", "skill.refused", "skill.refused", "skill.refused", "skill.refused", "skill.revised"])
})

it("makes a revision wait for what it cites, and current the moment that arrives", () => {
  const { library, rule } = setup()
  const waiting = ok(library.commitSkill({ ...app, text: skill(first), files }))
  expect(waiting).toMatchObject({ outcome: "waiting", reason: "it cites what MASP does not hold yet: rule:release/owner-authorizes" })
  expect(library.skillsFor("c:/app")).toEqual([])
  rule("release/owner-authorizes")
  expect(library.skillsFor("c:/app").map((s) => [s.path, s.current_revision])).toEqual([["release/npm", waiting.revision_id]])
  const linked = ok(library.commitSkill({ ...app, text: `---\nname: deploy\ndescription: Deploying.\n---\nSee \`skill:release/npm/publishing\` and [missing](notes.md).\n` }))
  expect(linked).toMatchObject({ outcome: "waiting", reason: "it cites what MASP does not hold yet: file:notes.md" })
})

it("lets a skill of every space cite only what every space has", () => {
  const { library, rule } = setup()
  rule("release/owner-authorizes")
  // The rule is one space's: a skill of every space that cites it is refused with the reason, and nothing is stored.
  expect(library.commitSkill({ scope: "all", text: skill(first), files })).toEqual({ outcome: "refused", reason: "a skill of every space cannot cite rule:release/owner-authorizes, which belongs to one space" })
  expect(library.skillsFor("c:/other")).toEqual([])
  // Once every space has the rule, the skill is every agent's.
  rule("release/owner-authorizes", "all")
  expect(library.commitSkill({ scope: "all", text: skill(first), files })).toMatchObject({ outcome: "current" })
  expect(library.skillsFor("c:/other").map((s) => s.name)).toEqual(["release-npm"])
})

it("lets two skills that cite each other both become current, and a moved skill answer at its old place", () => {
  const { library } = setup()
  const make = (name: string, body: string, masp = "") => library.commitSkill({ ...app, text: `---\nname: ${name}\ndescription: About ${name}.\n${masp}---\n${body}\n` })
  expect(make("alpha", "# Alpha\nSee `skill:beta/notes`.")).toMatchObject({ outcome: "waiting", reason: "it cites what MASP does not hold yet: skill:beta/notes" })
  expect(make("beta", "# Beta\nSee `skill:alpha`.\n\n## Notes\nThe notes.")).toMatchObject({ outcome: "current" })
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["alpha", "beta"])
  // Beta moves under an idea: its old place still answers, and what cites the old place still resolves.
  expect(make("beta", "# Beta\nSee `skill:alpha`.\n\n## Notes\nThe notes, moved.", "masp:\n  path: guides/beta\n")).toMatchObject({ outcome: "current" })
  expect(library.skillsFor("c:/app").map((s) => s.path)).toEqual(["alpha", "guides/beta"])
  expect(library.readSection("c:/app", "skills/beta/notes")?.section.text).toContain("moved")
  expect(library.readSection("c:/app", "skills/guides/beta/notes")?.section.text).toContain("moved")
  expect(make("alpha", "# Alpha\nSee `skill:beta/notes` again.")).toMatchObject({ outcome: "current" })
})

it("never mixes two writers: the second, written from an older revision, is a conflict and changes nothing", () => {
  const { repo, library, rule } = setup()
  rule("release/owner-authorizes")
  const one = ok(library.commitSkill({ ...app, text: skill(first), files }))
  const two = ok(library.commitSkill({ ...app, text: skill(`${first}\n\n## A\nFirst writer.`), files, follows: one.revision_id }))
  const late = library.commitSkill({ ...app, text: skill(`${first}\n\n## B\nSecond writer.`), files, follows: one.revision_id })
  expect(late).toMatchObject({ outcome: "conflict" })
  expect(library.skillsFor("c:/app")[0]!.current_revision).toBe(two.revision_id)
  expect(library.readSection("c:/app", "skills/release/npm/b")).toBeUndefined()
  expect(repo.getSkillRevision(late.outcome === "conflict" ? late.revision_id : "")).toMatchObject({ state: "failed", body: expect.stringContaining("Second writer.") })
  expect(repo.listEvents({ since: 0, limit: 200 }).map((e) => e.type)).toContain("conflict.found")
})

it("keeps a section that another skill's current revision cites", () => {
  const { library, rule } = setup()
  rule("release/owner-authorizes")
  ok(library.commitSkill({ ...app, text: skill(first), files }))
  const guide = (body: string) => library.commitSkill({ ...app, text: `---\nname: guide\ndescription: A guide.\n---\n# Guide\n${body}\n` })
  expect(guide("Before a release read `skill:release/npm/publishing`.")).toMatchObject({ outcome: "current" })
  const without = first.replace("## Publishing", "## Shipping")
  expect(library.commitSkill({ ...app, text: skill(without), files })).toMatchObject({ outcome: "failed", reason: 'it removes "publishing", which skills/guide cites' })
  expect(library.readSection("c:/app", "skills/release/npm/publishing")).toBeDefined()
  // Once the guide no longer cites it, the section may go.
  expect(guide("Before a release read the release skill.")).toMatchObject({ outcome: "current" })
  expect(library.commitSkill({ ...app, text: skill(without + " And more."), files })).toMatchObject({ outcome: "current" })
})

it("lets a skill that cites an update rule be changed, as long as it keeps citing it", () => {
  // (a skill that cites an update rule can be changed: the citation is in its front matter, not in a section's text)
  const { library, rule } = setup()
  rule("release/owner-authorizes")
  rule("skills/check-before-change")
  const update = "  update: [\"rule:skills/check-before-change\"]\n"
  ok(library.commitSkill({ ...app, text: skill(first, update), files }))
  expect(library.commitSkill({ ...app, text: skill(first + " Then tag.", update), files })).toMatchObject({ outcome: "current" })
  expect(library.readSection("c:/app", "skills/release/npm/publishing")?.section.text).toContain("Then tag.")
})

it("reads a link in a reference file from that file's own folder", () => {
  const { library } = setup()
  const text = "---\nname: iam\ndescription: IAM.\n---\n# IAM\nSee [policies](references/policies.md).\n"
  const policies = { path: "references/policies.md", text: "# Policies\nSee [pitfalls](pitfalls.md), [the same](./pitfalls.md) and [deep](more/notes.md). Back to [the skill](../SKILL.md), [from the root](references/more/notes.md), [by the host's name](${CLAUDE_SKILL_DIR}/references/pitfalls.md) and [not a path](${OTHER_DIR}/x.md).\n" }
  const folder = [policies, { path: "references/pitfalls.md", text: "# Pitfalls\nMind the null check.\n" }, { path: "references/more/notes.md", text: "# Notes\nSee [pitfalls](../pitfalls.md).\n" }]
  expect(ok(library.commitSkill({ ...app, text, files: folder }))).toMatchObject({ outcome: "current" })
  // Written from the skill's root in a file of a sub-folder: where nothing is beside the file, the root is what it means.
  const rooted = ok(library.commitSkill({ ...app, text: text.replace("name: iam", "name: iam-rooted"), files: [{ path: "references/policies.md", text: "# Policies\nSee [pitfalls](pitfalls.md) and [notes](references/more/notes.md).\n" }, { path: "pitfalls.md", text: "# Pitfalls\nAt the root.\n" }, { path: "references/more/notes.md", text: "# Notes\n" }] }))
  expect(rooted).toMatchObject({ outcome: "current" })
  // A file that is nowhere is still reported, by the path the link means.
  const lost = ok(library.commitSkill({ ...app, text: text.replace("name: iam", "name: iam-two"), files: [policies, { path: "references/more/notes.md", text: "# Notes\n" }] }))
  expect(lost.outcome).toBe("waiting")
  expect((lost as { reason: string }).reason).toContain("file:references/pitfalls.md")
  expect((lost as { reason: string }).reason).not.toContain("OTHER_DIR")
  expect(linkedFile("references/a.md", "b.md")).toBe("references/b.md")
  expect(linkedFile("SKILL.md", "references/b.md")).toBe("references/b.md")
  expect(linkedFile("references/deep/a.md", "../../SKILL.md")).toBe("SKILL.md")
  expect(linkedFile("references/a.md", "../../outside.md")).toBe("../../outside.md")
})
