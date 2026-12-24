import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"
import { LibraryFind } from "../src/services/libraryFind.js"

// LibraryFind.find (LLD 17 §8.1 to §8.3, §7.4): the answer of masp_tool_find on the `rules` and `skills` branches.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const rule = (path: string, when: string, text: string) => library.addRule({ scope: "space", space_key: "c:/app", path, text: `---\ntitle: ${path.split("/").pop()!.replace(/-/g, " ")}\n${when}\n---\n${text}\n` })
  const skill = (name: string, path: string, body: string, more = "") => library.commitSkill({ scope: "space", space_key: "c:/app", text: `---\nname: ${name}\ndescription: About ${name}.\nmasp:\n  path: ${path}\n${more}---\n${body}\n` })
  rule("release/owner-authorizes", "when:\n  commands: [\"git tag v*\"]\n  tasks: [release]", "Every release needs the owner's authorization.")
  rule("release/no-retag", "when:\n  tasks: [release]", "Never overwrite or re-tag a published tag.")
  rule("secrets/never-in-messages", "when: always", "Never put a credential in a message.")
  skill("release-npm", "release/npm", "# Release to npm\nThree steps.\n\n## Before you tag\n<!-- masp: when.tasks [\"release\"] -->\nThis follows `rule:release/owner-authorizes`. Then see `skill:release/npm/publishing`.\n\n## Publishing\nRun the dry run, then publish the package.")
  skill("aws-cdk", "cloud/aws/cdk", "# CDK\n\n## Bootstrapping\nBootstrap the environment before the first deploy.\n\n## Deploying\nDeploy the stack with the pipeline.")
  skill("aws-iam", "cloud/aws/iam", "# IAM\n\n## Roles\nCreate a role with a trust policy.")
  return { find: (path: string, more: { task?: string; query?: string } = {}, seen?: string[]) => new LibraryFind(library, repo).find("c:/app", { path, ...more }, seen ? { rules: new Set(seen), sections: new Set() } : undefined) }
}

it("reads a rule by its path and lists a branch of rules, never the whole set", () => {
  const { find } = setup()
  expect(find("rules/release/no-retag")).toEqual({ kind: "rule", rule: { path: "rules/release/no-retag", title: "no retag", text: "Never overwrite or re-tag a published tag." } })
  expect(find("rules")).toEqual({ kind: "list", path: "rules", more: 0, items: [{ path: "rules/release", line: "", count: 2 }, { path: "rules/secrets", line: "", count: 1 }] })
  expect(find("rules/release/")).toMatchObject({ kind: "list", items: [{ path: "rules/release/no-retag", line: "no retag" }, { path: "rules/release/owner-authorizes", line: "owner authorizes" }] })
  expect(find("rules/none")).toEqual({ kind: "none", path: "rules/none" })
  expect(find("tools")).toEqual({ kind: "none", path: "tools" })
})

it("gives the rules of a task, and a rule found by its wording", () => {
  const { find } = setup()
  expect(find("rules", { task: "release" })).toMatchObject({ kind: "task", rules: [{ path: "rules/release/no-retag" }, { path: "rules/release/owner-authorizes" }], rule_paths: [] })
  expect(find("rules", { query: "may I put a credential in a message?" })).toMatchObject({ kind: "search", rules: [{ path: "rules/secrets/never-in-messages" }] })
  expect(find("rules", { query: "kubernetes" })).toMatchObject({ kind: "search", confident: false, rules: [] })
})

it("walks the ideas above the skills by name, with how many skills each holds", () => {
  const { find } = setup()
  expect(find("skills")).toEqual({ kind: "list", path: "skills", more: 0, items: [{ path: "skills/cloud", line: "", count: 2 }, { path: "skills/release", line: "", count: 1 }] })
  expect(find("skills/cloud/aws")).toMatchObject({ items: [{ path: "skills/cloud/aws/cdk", line: "About aws-cdk." }, { path: "skills/cloud/aws/iam", line: "About aws-iam." }] })
})

it("reads one section with the rules it cites as text, and as a path once the context holds them", () => {
  const { find } = setup()
  const first = find("skills/release/npm/before-you-tag")
  expect(first).toMatchObject({ kind: "section", parent: "skills/release/npm", section: { title: "Before you tag", rules: [{ path: "rules/release/owner-authorizes", text: "Every release needs the owner's authorization." }], rule_paths: [], cites: ["skills/release/npm/publishing"] }, siblings: [{ path: "skills/release/npm/publishing" }] })
  expect(find("skills/release/npm/before-you-tag", {}, ["rules/release/owner-authorizes"])).toMatchObject({ section: { rules: [], rule_paths: ["rules/release/owner-authorizes"] } })
  expect(find("skills/release/npm")).toMatchObject({ kind: "section", section: { text: expect.stringContaining("Three steps.") }, siblings: [{ path: "skills/release/npm/before-you-tag" }, { path: "skills/release/npm/publishing" }] })
})

it("answers a task with its rules and the section that is for it, with no search", () => {
  const { find } = setup()
  expect(find("skills", { task: "release" })).toMatchObject({ kind: "task", task: "release", rules: [{ path: "rules/release/no-retag" }, { path: "rules/release/owner-authorizes" }], section: { path: "skills/release/npm/before-you-tag" }, sections: [] })
  expect(find("skills", { task: "migrate" })).toMatchObject({ kind: "task", rules: [], sections: [] })
})

it("gives a search's best section as text only when it clearly leads, and narrows to one idea when asked to", () => {
  const { find } = setup()
  expect(find("skills", { query: "how do I bootstrap the environment" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/cloud/aws/cdk/bootstrapping" } })
  const unsure = find("skills", { query: "deploy the stack and publish the package" })
  expect(unsure).toMatchObject({ kind: "search", confident: false })
  expect(unsure.kind === "search" && unsure.section).toBeUndefined()
  expect(unsure.kind === "search" && unsure.ideas.map((i) => i.path).sort()).toEqual(["skills/cloud", "skills/release"])
  expect(find("skills/release", { query: "deploy the stack and publish the package" })).toMatchObject({ confident: true, section: { path: "skills/release/npm/publishing" } })
  expect(find("skills", { query: "kubernetes" })).toEqual({ kind: "search", confident: false, rules: [], paths: [], ideas: [] })
})
