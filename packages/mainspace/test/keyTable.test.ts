import { expect, it } from "vitest"
import { checkAction, LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"

// LibraryService.keyTable (LLD 17 §4.4, §10), with texts: what an adapter holds to run the check, and what it fetches
// at the moment of a match.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const rule = (path: string, when: string, text: string, scope: "space" | "all" = "space", more = "") => library.addRule({ scope, ...(scope === "space" ? { space_key: "c:/app" } : {}), path, text: `---\ntitle: ${path}\n${when}\n${more}---\n${text}\n` })
  const skill = (name: string, body: string, masp = "", scope: "space" | "all" = "space") => library.commitSkill({ scope, ...(scope === "space" ? { space_key: "c:/app" } : {}), text: `---\nname: ${name}\ndescription: About ${name}.\n${masp}---\n${body}\n` })
  return { library, rule, skill }
}
const install = "```sh\nnpm install\n```"

it("holds the keys and the paths of what an Agent can use, and no text", () => {
  const { library, rule, skill } = setup()
  rule("release/owner-authorizes", "when:\n  commands: [\"git tag v*\"]", "Every release needs the owner's authorization.", "space", "enforce: once\nverify: The owner said yes.\n")
  rule("secrets/never-in-messages", "when: always", "Never put a credential in a message.", "all")
  skill("release-npm", "# Release\n\n## Before you tag\n<!-- masp: when.commands [\"git tag v*\"]; required -->\nAsk first.\n\n## Publishing\n```sh\nnpm publish --provenance\n```", "masp:\n  path: release/npm\n  when:\n    words: [release]\n")
  const table = library.keyTable("c:/app")
  expect(table.rules).toEqual([
    { id: expect.stringMatching(/^rul_/), path: "rules/release/owner-authorizes", scope: "space", when: { commands: ["git tag v*"] }, enforce: true, verify: "The owner said yes." },
    { id: expect.stringMatching(/^rul_/), path: "rules/secrets/never-in-messages", scope: "all", when: "always", enforce: false, verify: null },
  ])
  expect(table.sections.map((s) => [s.path, s.keys, s.derived, s.required])).toEqual([
    ["skills/release/npm", { words: ["release"] }, false, false],
    ["skills/release/npm/before-you-tag", { commands: ["git tag v*"] }, false, true],
    ["skills/release/npm/publishing", { commands: ["npm publish*"] }, true, false],
  ])
  expect(JSON.stringify(table)).not.toContain("authorization")
  const check = checkAction(table, { kind: "command", text: "git tag v1.0.0" }, { rules: new Set(), sections: new Set() })
  expect(check).toMatchObject({ rules: [{ path: "rules/release/owner-authorizes" }], sections: [{ path: "skills/release/npm/before-you-tag" }], hold: true })
  expect(library.texts("c:/app", ["rules/release/owner-authorizes", "skills/release/npm/before-you-tag", "rules/none"])).toEqual({
    "rules/release/owner-authorizes": "Every release needs the owner's authorization.", "skills/release/npm/before-you-tag": expect.stringContaining("Ask first."),
  })
  expect(library.texts("c:/other", ["rules/release/owner-authorizes", "rules/secrets/never-in-messages"])).toEqual({ "rules/secrets/never-in-messages": "Never put a credential in a message." })
})

it("keeps a derived key only while few skills carry it", () => {
  const { library, skill } = setup()
  for (const name of ["a", "b", "c"]) skill(name, `# ${name}\n\n## Setup\n${install}\n`)
  skill("deploy", "# Deploy\n\n## Ship\n```sh\nfly deploy\n```\n")
  const derived = () => library.keyTable("c:/app").sections.filter((s) => s.derived).map((s) => [s.path, s.keys])
  expect(derived()).toEqual([["skills/a/setup", { commands: ["npm install*"] }], ["skills/b/setup", { commands: ["npm install*"] }], ["skills/c/setup", { commands: ["npm install*"] }], ["skills/deploy/ship", { commands: ["fly deploy*"] }]])
  skill("d", `# d\n\n## Setup\n${install}\n`)
  expect(derived()).toEqual([["skills/deploy/ship", { commands: ["fly deploy*"] }]])
})

it("lets a space's own rule and skill stand in for the ones of every space at the same place", () => {
  const { library, rule, skill } = setup()
  rule("tools/package-manager", "when:\n  commands: [\"npm install*\"]", "Use npm.", "all")
  rule("tools/package-manager", "when:\n  commands: [\"npm install*\"]", "Use pnpm here.")
  skill("deploy", "# Deploy\nEvery space's way.", "", "all")
  skill("deploy", "# Deploy\nThis space's way.")
  expect(library.keyTable("c:/app").rules.map((r) => [r.path, r.scope])).toEqual([["rules/tools/package-manager", "space"]])
  expect(library.texts("c:/app", ["rules/tools/package-manager", "skills/deploy"])).toEqual({ "rules/tools/package-manager": "Use pnpm here.", "skills/deploy": expect.stringContaining("This space's way.") })
  expect(library.texts("c:/other", ["rules/tools/package-manager", "skills/deploy"])).toEqual({ "rules/tools/package-manager": "Use npm.", "skills/deploy": expect.stringContaining("Every space's way.") })
})

it("stamps the table so it is fetched again only when something in it changed", () => {
  const { library, rule } = setup()
  const empty = library.keyTable("c:/app").version
  expect(library.keyTable("c:/app").version).toBe(empty)
  rule("a/b", "when:\n  tools: [Write]", "A rule.")
  const one = library.keyTable("c:/app").version
  expect(one).not.toBe(empty)
  library.proposeRule({ scope: "space", space_key: "c:/app", path: "a/b", text: "---\ntitle: a/b\nwhen:\n  tools: [Edit]\n---\nA rule.\n" })
  expect(library.keyTable("c:/app").version).toBe(one)
  expect(library.keyTable("c:/other").version).toBe(empty)
})

it("names each skill with its place in the tree and the update rules it cites, and tells a new context only what applies to everything", () => {
  const { library, rule, skill } = setup()
  rule("skills/check-first", "when:\n  updates: [\"skills/**\"]", "Check a skill before you change it.")
  rule("secrets/never-in-messages", "when: always", "Never put a credential in a message.", "all")
  rule("space/ask-first", "when: always", "Ask before you delete.")
  rule("release/tag-check", "when:\n  commands: [\"git tag v*\"]", "A tag is the version.")
  skill("release-npm", "# Release\nThree steps.", "masp:\n  path: release/npm\n  required: true\n  update: [\"rule:skills/check-first\"]\n")
  skill("notes", "# Notes\nKeep them short.")
  expect(library.keyTable("c:/app").skills).toEqual([{ name: "notes", path: "skills/notes", update: [] }, { name: "release-npm", path: "skills/release/npm", update: ["rules/skills/check-first"] }])
  // A space's rule before a rule of every space; the rest is a count; the required skill is the one line.
  expect(library.startFor("c:/app")).toEqual({
    rules: [{ path: "rules/space/ask-first", title: "space/ask-first", text: "Ask before you delete." }, { path: "rules/secrets/never-in-messages", title: "secrets/never-in-messages", text: "Never put a credential in a message." }],
    more_rules: 2, skills: 2, ideas: ["notes", "release"], more_ideas: 0, lines: [{ path: "skills/release/npm", line: "About release-npm." }], more_lines: 0,
  })
  expect(library.startFor("c:/elsewhere")).toMatchObject({ rules: [{ path: "rules/secrets/never-in-messages" }], more_rules: 0, skills: 0 })
})
