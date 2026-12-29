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
  return { find: (path: string, more: { task?: string; query?: string; keywords?: string[]; asks?: boolean; whole?: boolean; inUse?: Set<string> } = {}, seen?: string[]) => new LibraryFind(library, repo).find("c:/app", { path, ...more }, seen ? { rules: new Set(seen), sections: new Set() } : undefined) }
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
  // A skill that is only a title above its sections answers at its own place with them, so a pointer to it never misses.
  expect(find("skills/cloud/aws/cdk")).toMatchObject({ kind: "list", path: "skills/cloud/aws/cdk", items: [{ path: "skills/cloud/aws/cdk/bootstrapping" }, { path: "skills/cloud/aws/cdk/deploying" }] })
})

it("answers a task stated in one sentence with its rules, the section declared for it and its skills as cards", () => {
  const { find } = setup()
  const task = find("skills", { task: "Releasing the package to npm", keywords: ["publish", "dry run"] })
  expect(task).toMatchObject({ kind: "task", task: "Releasing the package to npm", rules: [{ path: "rules/release/no-retag" }, { path: "rules/release/owner-authorizes" }], rule_paths: [], section: { path: "skills/release/npm/before-you-tag" } })
  expect(task.kind === "task" && task.skills).toEqual([{ path: "skills/release/npm", line: "About release-npm.", parts: expect.arrayContaining(["skills/release/npm/publishing"]) }])
  // The place does not matter, and a rule the context holds is named, not given again.
  expect(find("rules", { task: "Releasing the package to npm" }, ["rules/release/no-retag"])).toMatchObject({ kind: "task", rules: [{ path: "rules/release/owner-authorizes" }], rule_paths: ["rules/release/no-retag"], section: { path: "skills/release/npm/before-you-tag" } })
  // A task nothing is for: no rules, no section, no cards.
  const none = find("skills", { task: "migrate the database" })
  expect(none).toEqual({ kind: "task", task: "migrate the database", rules: [], rule_paths: [], skills: [] })
})

it("serves the skill the search is sure of whole to a session that reports, the rest as cards, and asks for the report", () => {
  const { find } = setup()
  const task = find("skills", { task: "Releasing the package to npm", keywords: ["publish", "dry run"], whole: true })
  expect(task).toMatchObject({ kind: "task", whole: [{ path: "skills/release/npm", line: "About release-npm.", text: expect.stringContaining("Run the dry run, then publish the package.") }], skills: [], report: expect.stringContaining("report on each skill") })
  // MASP's own markers are not in it, and its own section is in the whole text, so it is not given again.
  expect(task.kind === "task" && task.whole![0]!.text).not.toContain("<!-- masp")
  expect(task.kind === "task" && task.section).toBeUndefined()
  // A skill the context already holds whole comes as a card.
  expect(find("skills", { task: "Releasing the package to npm", keywords: ["publish", "dry run"], whole: true, inUse: new Set(["skills/release/npm"]) })).toMatchObject({ whole: [], skills: [{ path: "skills/release/npm" }] })
  // A task nothing is for gets no report line.
  expect(find("skills", { task: "migrate the database", whole: true })).toEqual({ kind: "task", task: "migrate the database", rules: [], rule_paths: [], whole: [], skills: [] })
})

it("gives a search's best section as text only when it clearly leads, and narrows to one idea when asked to", () => {
  const { find } = setup()
  expect(find("skills", { query: "how do I bootstrap the environment" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/cloud/aws/cdk/bootstrapping" } })
  const unsure = find("skills", { query: "deploy the stack and publish the package" })
  expect(unsure).toMatchObject({ kind: "search", confident: false })
  expect(unsure.kind === "search" && unsure.section).toBeUndefined()
  expect(unsure.kind === "search" && unsure.ideas.map((i) => i.path).sort()).toEqual(["skills/cloud", "skills/release"])
  // Not sure: the caller chooses. Each candidate comes with its small context, the words most its own, and one line says so.
  expect(unsure.kind === "search" && unsure.paths).toContainEqual({ path: "skills/cloud/aws/cdk/deploying", line: expect.stringMatching(/^deploying, /) })
  expect(unsure.kind === "search" && unsure.hint).toBe("Candidates, best first, each with a line about it. Read the one that fits: masp_tool_find {path}.")
  expect(find("skills/release", { query: "deploy the stack and publish the package" })).toMatchObject({ confident: true, section: { path: "skills/release/npm/publishing" } })
  expect(find("skills", { query: "kubernetes" })).toEqual({ kind: "search", confident: false, rules: [], paths: [], ideas: [] })
})

it("never lists more than twenty lines: more names come as groups in order, down to the skills, and adding skills moves no path", () => {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const add = (from: number, to: number) => { for (let i = from; i < to; i++) library.commitSkill({ scope: "space", space_key: "c:/app", text: `---\nname: tool-${String(i).padStart(4, "0")}\ndescription: Tool ${i}.\n---\n# Tool ${i}\nWhat tool ${i} does.\n` }) }
  const find = (path: string) => new LibraryFind(library, repo).find("c:/app", { path })
  add(0, 450)
  const top = find("skills")
  if (top.kind !== "list") throw new Error("a list")
  expect(top.items).toHaveLength(20)
  expect(top.items[0]).toEqual({ path: "skills/[tool-0000:tool-0022]", line: "tool-0000 to tool-0022", count: 23 })
  expect(top.items.reduce((n, item) => n + (item.count ?? 1), 0)).toBe(450)
  // A group is listed the same way, and the last level names the skills themselves.
  const group = find("skills/[tool-0000:tool-0022]")
  if (group.kind !== "list") throw new Error("a list")
  expect(group.items.length).toBeLessThanOrEqual(20)
  expect(group.items[0]).toEqual({ path: "skills/[tool-0000:tool-0001]", line: "tool-0000 to tool-0001", count: 2 })
  expect(find("skills/[tool-0000:tool-0001]")).toEqual({ kind: "list", path: "skills/[tool-0000:tool-0001]", more: 0, items: [{ path: "skills/tool-0000", line: "Tool 0." }, { path: "skills/tool-0001", line: "Tool 1." }] })
  // More skills: the groups change, no skill's path does.
  add(450, 500)
  expect(find("skills/tool-0007")).toMatchObject({ kind: "section", section: { path: "skills/tool-0007" } })
  const after = find("skills")
  expect(after.kind === "list" && after.items).toHaveLength(20)
  expect(find("skills/[zz:zzz]")).toEqual({ kind: "none", path: "skills/[zz:zzz]" })
})

it("finds a skill under each idea it names, by listing, by path and by a search inside that idea", () => {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: aws-cdk\ndescription: The CDK.\nmasp:\n  path: cloud/aws/cdk\n  also: [deploy/aws]\n---\n# CDK\n\n## Bootstrapping\nBootstrap the environment before the first deploy.\n" })
  library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: notes\ndescription: Notes.\nmasp:\n  path: writing/notes\n---\n# Notes\nBootstrap your notes from the template.\n" })
  const find = (path: string, query?: string) => new LibraryFind(library, repo).find("c:/app", { path, ...(query ? { query } : {}) })
  expect(find("skills")).toMatchObject({ items: [{ path: "skills/cloud", count: 1 }, { path: "skills/deploy", count: 1 }, { path: "skills/writing", count: 1 }] })
  expect(find("skills/deploy/aws")).toMatchObject({ kind: "list", items: [{ path: "skills/deploy/aws/cdk", line: "The CDK." }] })
  // Read under the other idea, it answers with its own place; a search inside that idea finds it, and only it.
  expect(find("skills/deploy/aws/cdk/bootstrapping")).toMatchObject({ kind: "section", section: { path: "skills/cloud/aws/cdk/bootstrapping" } })
  expect(find("skills/deploy", "bootstrap")).toMatchObject({ kind: "search", confident: true, section: { path: "skills/cloud/aws/cdk/bootstrapping" }, paths: [] })
  expect(find("skills/writing", "bootstrap")).toMatchObject({ kind: "search", confident: true, section: { path: "skills/writing/notes" } })
  // The idea is dropped from the file: the skill is no longer listed there, and its old place still answers.
  library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: aws-cdk\ndescription: The CDK.\nmasp:\n  path: cloud/aws/cdk\n---\n# CDK\n\n## Bootstrapping\nBootstrap the environment before the first deploy.\n" })
  expect(find("skills/deploy")).toEqual({ kind: "none", path: "skills/deploy" })
  expect(find("skills/deploy/aws/cdk/bootstrapping")).toMatchObject({ kind: "section" })
})

it("searches by the caller's keywords beside its sentence, and asks for them when it is unsure and has none", () => {
  const { find } = setup()
  // The sentence shares no word with the section: nothing is found by it alone.
  expect(find("skills", { query: "get things ready one time" })).toEqual({ kind: "search", confident: false, rules: [], paths: [], ideas: [] })
  // The words the section would hold, from the caller, find it.
  expect(find("skills", { query: "get things ready one time", keywords: ["bootstrap", "environment"] })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/cloud/aws/cdk/bootstrapping" } })
  // A rule is found the same way.
  expect(find("rules", { query: "may I paste a password", keywords: ["credential", "secret"] })).toMatchObject({ kind: "search", rules: [{ path: "rules/secrets/never-in-messages" }] })
  // Unsure with no keywords: a caller whose tool has the input is asked for them; one whose tool has not is not, and
  // one that sent them is not asked again.
  const unsure = find("skills", { query: "deploy the stack and publish the package", asks: true })
  expect(unsure).toMatchObject({ kind: "search", confident: false })
  expect((unsure as { hint?: string }).hint).toContain("search again with `keywords`")
  expect((find("skills", { query: "deploy the stack and publish the package" }) as { hint?: string }).hint).not.toContain("keywords")
  // Its first leads by less than twice, which is not enough while MainSpace holds few sections.
  const sent = find("skills", { query: "deploy the stack and publish the package", keywords: ["pipeline"], asks: true })
  expect(sent).toMatchObject({ kind: "search", confident: false })
  expect((sent as { hint?: string }).hint).not.toContain("search again")
})

it("gives up to ten candidates to choose from, each with its author's sentence or the words most its own", () => {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const body = ["# Queues", ...Array.from({ length: 14 }, (_, i) => `## Queue ${i}\n${i === 3 ? "<!-- masp: about \"When the third queue stalls.\" -->\n" : ""}The worker of queue${i} drains its queue in batches.`)].join("\n\n")
  expect(library.commitSkill({ scope: "space", space_key: "c:/app", text: `---\nname: queues\ndescription: About queues.\n---\n${body}\n` })).toMatchObject({ outcome: "current" })
  const answer = new LibraryFind(library, repo).find("c:/app", { path: "skills", query: "which worker drains in batches" })
  expect(answer).toMatchObject({ kind: "search", confident: false })
  const paths = answer.kind === "search" ? answer.paths : []
  expect(paths).toHaveLength(10)
  expect(paths.find((p) => p.path === "skills/queues/queue-0")!.line).toMatch(/^queue, queue0, /)
  for (const p of paths) expect(p.line).not.toBe("")
  // The same line stands beside a section wherever it is listed: here, beside the one that was read.
  const read = new LibraryFind(library, repo).find("c:/app", { path: "skills/queues/queue-0" })
  expect(read.kind === "section" && read.siblings.find((s) => s.path === "skills/queues/queue-3")).toEqual({ path: "skills/queues/queue-3", line: "When the third queue stalls." })
})
