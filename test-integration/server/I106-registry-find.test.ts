import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { mcpTransport, sessionToken, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { find, ruleFile, skillFile, upload, type Entry, type Who } from "../helpers/library.js"

// LLD 17 §8 on the real server (I106, approved by the owner on 2026-12-24): accuracy, tokens and determinism of
// finding, at scale, and the fallback. Three routes, cheapest first: a task, a path, a search whose answer adapts to
// how sure it is. With 5,000 skills no listing is longer than twenty lines and no path moves when more arrive. No
// embedding is installed by this build: search runs on words alone, and `doctor` says so.
let server: RunningServer
let codex: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i106"
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
type Named = { path: string; line: string; count?: number }
type Answer = { kind: string; rules?: { path: string; text: string }[]; rule_paths?: string[]; section?: { path: string; text: string }; sections?: Named[]; paths?: Named[]; ideas?: Named[]; items?: Named[]; confident?: boolean; error?: string }
const ask = async (body: Record<string, unknown>) => { const started = performance.now(); const r = await find(codex, body); return { ms: performance.now() - started, status: r.status, body: r.body as Answer } }
const rule = (key: string, when: string, text: string, scope: "space" | "all" = "space"): Entry => ({ kind: "rule", scope, key, text: ruleFile(key.split("/").pop()!.replace(/-/g, " "), when, text) })
const skill = (name: string, body: string, masp = ""): Entry => ({ kind: "skill", scope: "space", key: name, text: skillFile(name, body, masp) })
const bulk = (i: number): Entry => skill(`bulk-${String(i).padStart(4, "0")}`, `# Bulk ${i}\nThe note about subject${i} and nothing else.`)
const send = async (entries: Entry[]) => { for (let i = 0; i < entries.length; i += 50) { const r = await upload(codex, entries.slice(i, i + 50)); expect(r.status).toBe(200); expect((r.body.results as { outcome: string }[]).every((x) => x.outcome === "current")).toBe(true) } }
const places = async () => new Map(((await asOwner(base(), "/v1/skills")).body.skills as { name: string; path: string }[]).map((s) => [s.name, s.path]))

beforeAll(async () => {
  server = await startServer()
  codex = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i106-codex", SPACE) }
  // Five rules for one task: two of the space, three of every space; and one found by its wording.
  const rules = [
    rule("release/b-changelog", "when:\n  tasks: [release]", "Write the changelog before the tag."),
    rule("release/a-owner", "when:\n  tasks: [release]", "The owner authorizes every release."),
    rule("all-release/c-notes", "when:\n  tasks: [release]", "Release notes name every breaking change.", "all"),
    rule("all-release/d-tag", "when:\n  tasks: [release]", "A tag is never moved once published.", "all"),
    rule("all-release/e-dry", "when:\n  tasks: [release]", "Run the dry run first.", "all"),
    rule("git/no-force-push", 'when:\n  commands: ["git push --force*"]', "Never force-push a shared branch."),
  ]
  expect((await upload(codex, rules)).status).toBe(200)
  for (const r of (await asOwner(base(), "/v1/rules")).body.rules as { id: string }[]) expect((await asOwner(base(), `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)
  await send([
    skill("i106-release", '# Releasing\n\n## Cutting it\n<!-- masp: when.tasks ["release"] -->\nCut the release from a clean main.\n\n## Announcing it\n<!-- masp: when.tasks ["release"] -->\nPost the changelog in the team channel.\n\n## Rolling back\nDeprecate the version rather than unpublishing it.'),
    skill("aws-deploy", "# AWS\n\n## Deploying\nDeploy the stack with the pipeline, one region at a time.", "  path: aws/deploy\n"),
    skill("gcp-deploy", "# GCP\n\n## Deploying\nDeploy the stack with the pipeline, one region at a time.", "  path: gcp/deploy\n"),
    skill("aws-cdk", "# CDK\n\n## Bootstrapping\nBootstrap the environment before the first deploy with the toolkit stack.", "  path: aws/cdk\n  also: [iac/aws]\n"),
  ])
}, 120_000)
afterAll(async () => { await server?.stop() })

it("I106: a task gives its rules in the fixed order with no search, a rule is found by its wording, and a path is one call", async () => {
  // The space's rules first, then every space's, each by its path: three as text, the rest as paths.
  const byTask = await ask({ path: "rules", task: "release" })
  expect(byTask.body).toMatchObject({ kind: "task", rules: [{ path: "rules/release/a-owner", text: "The owner authorizes every release." }, { path: "rules/release/b-changelog" }, { path: "rules/all-release/c-notes" }], rule_paths: ["rules/all-release/d-tag", "rules/all-release/e-dry"] })
  // With the rules, the first section that is for the task (in the skill's own order) as text, and the skill as a card.
  expect(byTask.body).toMatchObject({ section: { path: "skills/i106-release/cutting-it", text: expect.stringContaining("clean main") }, skills: [{ path: "skills/i106-release" }] })
  expect(byTask.body.section!.text).not.toContain("Deprecate")
  // The same task stated again in the same context: what it holds is named, not given again (§8.1).
  const again = await ask({ path: "skills", task: "release" })
  expect(again.body).toMatchObject({ kind: "task", rules: [{ path: "rules/all-release/d-tag" }, { path: "rules/all-release/e-dry" }], rule_paths: ["rules/release/a-owner", "rules/release/b-changelog", "rules/all-release/c-notes"], section: { path: "skills/i106-release/announcing-it" } })
  // A rule by its wording; the same question gives the same answer every time.
  const first = JSON.stringify((await ask({ path: "rules", query: "may I force push a shared branch?" })).body)
  expect(JSON.parse(first)).toMatchObject({ kind: "search", rules: [{ path: "rules/git/no-force-push" }] })
  for (let i = 0; i < 3; i++) expect(JSON.stringify((await ask({ path: "rules", query: "may I force push a shared branch?" })).body)).toBe(first)
  // An exact path: that section, and nothing of the others.
  const exact = await ask({ path: "skills/i106-release/rolling-back" })
  expect(exact.body).toMatchObject({ kind: "section", section: { path: "skills/i106-release/rolling-back", text: expect.stringContaining("Deprecate the version") } })
  // Its siblings come as paths with their one line each, never as text.
  expect(exact.body.section!.text).not.toContain("clean main")
  expect((exact.body as { siblings?: { path: string }[] }).siblings!.map((s) => s.path)).toEqual(["skills/i106-release/announcing-it", "skills/i106-release/cutting-it"])
})

it("I106: a search that is sure gives the section's text and a few paths; one that is not gives the ideas and paths, and no text", async () => {
  const sure = await ask({ path: "skills", query: "how do I bootstrap the environment with the toolkit" })
  expect(sure.body).toMatchObject({ kind: "search", confident: true, section: { path: "skills/aws/cdk/bootstrapping", text: expect.stringContaining("Bootstrap the environment") } })
  expect(sure.body.paths!.length).toBeLessThanOrEqual(4)
  // Two sections that answer equally well: no text is paid into the context, only where to look.
  const unsure = await ask({ path: "skills", query: "deploy the stack with the pipeline" })
  expect(unsure.body).toMatchObject({ kind: "search", confident: false })
  expect(unsure.body.section).toBeUndefined()
  expect(unsure.body.ideas!.map((i) => i.path)).toEqual(expect.arrayContaining(["skills/aws", "skills/gcp"]))
  expect(unsure.body.ideas!.length).toBeLessThanOrEqual(5)
  // Up to ten candidates, each with its small context, for the caller to choose from (§8.3).
  expect(unsure.body.paths!.length).toBeLessThanOrEqual(10)
  expect(JSON.stringify(unsure.body).length).toBeLessThan(2_500)
  // The same words inside one idea search that branch only.
  expect((await ask({ path: "skills/gcp", query: "deploy the stack with the pipeline" })).body).toMatchObject({ confident: true, section: { path: "skills/gcp/deploy/deploying" } })
  // A skill under two ideas is listed and found under both.
  expect((await ask({ path: "skills/iac/aws" })).body).toMatchObject({ kind: "list", items: [{ path: "skills/iac/aws/cdk" }] })
  expect((await ask({ path: "skills/iac", query: "bootstrap the environment" })).body).toMatchObject({ confident: true, section: { path: "skills/aws/cdk/bootstrapping" } })
})

it("I106: with 5,000 skills no listing is longer than twenty lines, a search still answers in one call, and adding 500 moves no path", async () => {
  await send(Array.from({ length: 5_000 }, (_, i) => bulk(i)))
  const before = await places()
  expect(before.size).toBe(5_004)

  // Walk the tree from its top: every listing on the way has at most twenty lines, and it ends at skills.
  let listed = 0, depth = 0
  const walk = async (path: string, level: number): Promise<void> => {
    const answer = await ask({ path })
    expect(answer.body.kind).toBe("list")
    expect(answer.body.items!.length).toBeLessThanOrEqual(20)
    depth = Math.max(depth, level)
    // Follow the first, the middle and the last line of each listing down.
    const items = answer.body.items!
    for (const item of [items[0]!, items[Math.floor(items.length / 2)]!, items.at(-1)!].filter((x, i, all) => all.indexOf(x) === i)) {
      if (item.path.includes("[")) await walk(item.path, level + 1)
      else listed++
    }
  }
  await walk("skills", 1)
  expect(listed).toBeGreaterThan(0)
  expect(depth).toBeLessThanOrEqual(3)
  const top = (await ask({ path: "skills" })).body.items!
  expect(top.reduce((n, item) => n + (item.count ?? 1), 0)).toBe(5_005)

  // One skill among them, by a sentence: one call, the right section, and not slowly.
  const found = await ask({ path: "skills", query: "the note about subject3141" })
  expect(found.body).toMatchObject({ kind: "search", confident: true, section: { path: "skills/bulk-3141" } })
  expect(found.ms).toBeLessThan(2_000)
  expect((await ask({ path: "skills/bulk-4999" })).ms).toBeLessThan(2_000)
  expect((await ask({ path: "skills", query: "bootstrap the environment with the toolkit" })).body).toMatchObject({ confident: true, section: { path: "skills/aws/cdk/bootstrapping" } })

  // 500 more: every skill that was there is where it was, and the top is still twenty lines.
  await send(Array.from({ length: 500 }, (_, i) => bulk(5_000 + i)))
  const after = await places()
  expect(after.size).toBe(5_504)
  for (const [name, path] of before) expect(after.get(name)).toBe(path)
  expect((await ask({ path: "skills" })).body.items!.length).toBeLessThanOrEqual(20)
  expect((await ask({ path: "skills/bulk-0007" })).body).toMatchObject({ kind: "section" })
}, 300_000)

it("I106: the `task` input is in the tool every host lists, the branches answer over /mcp, and doctor says search runs on words alone", async () => {
  const client = new Client({ name: "i106", version: "0" })
  await client.connect(mcpTransport(base(), "codex"))
  try {
    const tool = (await client.listTools()).tools.find((t) => t.name === "masp_tool_find")!
    expect(Object.keys((tool.inputSchema as { properties: Record<string, unknown> }).properties)).toEqual(expect.arrayContaining(["path", "query", "task"]))
    expect(tool.description).toContain("The `rules` branch holds the rules for each case and the `skills` branch how things are done here")
    const call = await client.callTool({ name: "masp_tool_find", arguments: { path: "rules", task: "release", agent_id: codex.agent, agent_token: await sessionToken(base(), codex.agent) } }) as { structuredContent: Answer }
    // This context already holds those rules, so they come by path (§8.1).
    expect(call.structuredContent).toMatchObject({ kind: "task", rule_paths: expect.arrayContaining(["rules/release/a-owner", "rules/release/b-changelog", "rules/all-release/c-notes"]) })
  } finally { await client.close() }
  const out = (() => { try { return execFileSync(process.execPath, [CLI, "doctor", "--server", base()], { env: { ...process.env, MASP_DATA_DIR: server.dataDir }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }) } catch (e) { return String((e as { stdout?: string }).stdout ?? "") } })()
  expect(out).toContain("rules and skills: search by words only; the embedding for search by meaning is not installed")
  expect((await (await fetch(base() + "/healthz")).json() as { search: string }).search).toBe("words")
}, 60_000)
