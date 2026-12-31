import { afterAll, beforeAll, expect, it } from "vitest"
import { REGISTRY_CONDITIONS, REPORT_REMIND, TASK_STEP, TASK_TOOLS_CONTRACT, TOOLS_CONTRACT, type AgentUsage, type UsageConditions } from "@masp/shared"
import { authHeaders, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { find, keys, manifest, ruleFile, skillFile, texts, upload, type Entry, type Who } from "../helpers/library.js"

// LLD 17 §13 on the real server (I121, approved by the owner on 2026-12-24): the registry's token cost is measured and
// not assumed. Whatever MASP puts in front of a model for rules and skills is counted under its own condition, as about
// four characters a token, and the owner's conditions report shows it. A check that finds nothing counts nothing.
// Upgraded for §7.8 (owner, 2026-12-28): a skill served whole, the cards after a compaction, the report and its
// reminder are each counted under their own condition too.
let server: RunningServer
let agent: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i121"
const owner = async <T>(path: string): Promise<T> => { const r = await fetch(base() + path, { headers: authHeaders(base()) }); expect(r.status, path).toBe(200); return await r.json() as T }
const rule = (key: string, when: string, text: string, more = ""): Entry => ({ kind: "rule", scope: "space", key, text: ruleFile(key.split("/").pop()!.replace(/-/g, " "), when, text, more) })
const NPM = "In this project install every dependency with npm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const tokens = (text: string) => Math.ceil(text.length / 4)
const register = (contract: number) => post(base(), { ...registerBody({ platform: "claude-code", host_session_id: "i121-session", handle: "@claude-i121" }), directory: SPACE, host_created_at: Date.now(), host_updated_at: Date.now(), tools_contract: contract })
const counted = async () => new Map((await owner<AgentUsage>(`/v1/agents/${agent.agent}/usage?period=1h`)).conditions?.map((c) => [c.condition, c]) ?? [])

beforeAll(async () => {
  server = await startServer()
  // A session whose tool list has `task` but not yet `report`: it is told of the registry when its context starts and
  // asked for a task, and its skills come as pointers. Later it registers again with the current list (§7.8).
  const id = (await register(TASK_TOOLS_CONTRACT)).json.agent_id as string
  agent = { base: base(), platform: "claude-code", agent: id }
  expect((await upload(agent, [
    rule("secrets/never-in-messages", "when: always", "Never put a credential in a message."),
    rule("release/tag-check", 'when:\n  commands: ["git tag v*"]', "A release tag is the version in package.json."),
    rule("release/owner-authorizes", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's authorization.", "enforce: once\n"),
    rule("tools/use-npm", 'when:\n  commands: ["* install*"]', NPM),
    rule("tools/use-pnpm", 'when:\n  commands: ["* install*"]', NPM.replace("with npm", "with pnpm")),
  ])).status).toBe(200)
  for (const r of (await asOwner(base(), "/v1/rules")).body.rules as { id: string }[]) expect((await asOwner(base(), `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)
  expect((await upload(agent, [{ kind: "skill", scope: "space", key: "i121-release", text: skillFile("i121-release", '# Releasing\n\n## Before you tag\n<!-- masp: when.commands ["git tag v*"] -->\nCheck the changelog. This follows `rule:release/tag-check`.\n\n## Publishing\n<!-- masp: when.commands ["npm publish*"]; required -->\nRun the dry run first.\n\n## Versions\n<!-- masp: when.commands ["npm version*"]; inject -->\nPatch for fixes, minor for features.', "  required: true\n") }])).body.results).toMatchObject([{ outcome: "current" }])
}, 60_000)
afterAll(async () => { await server?.stop() })

it("I121: what the registry adds to a context is counted under its own condition, and a check that finds nothing counts nothing", async () => {
  expect((await counted()).size).toBe(0)
  // Reading the keys, and a manifest of a context that goes on, add nothing to any context: nothing is counted.
  await keys(agent)
  await manifest(agent, [])
  expect((await counted()).size).toBe(0)

  // A context starts: the rules for everything and the skill index.
  await manifest(agent, [], true)
  let c = await counted()
  expect(c.get("rule_always")).toMatchObject({ requests: 1 })
  expect(c.get("rule_always")!.tokens).toBeGreaterThanOrEqual(tokens("- rules/secrets/never-in-messages (never in messages): Never put a credential in a message."))
  expect(c.get("skill_index")).toMatchObject({ requests: 1 })
  expect(c.get("skill_index")!.tokens).toBeGreaterThan(10)

  // A rule at its case, with a pointer to the section for the same command.
  await texts(agent, { rules: ["rules/release/tag-check"], sections: ["skills/i121-release/before-you-tag"] })
  c = await counted()
  expect(c.get("rule_trigger")).toEqual({ condition: "rule_trigger", requests: 1, tokens: tokens("[MASP rule] rules/release/tag-check: A release tag is the version in package.json.") })
  expect(c.get("skill_hint")).toEqual({ condition: "skill_hint", requests: 1, tokens: tokens('[MASP skill] skills/i121-release/before-you-tag applies to this action. Read it first: masp_tool_find {path: "skills/i121-release/before-you-tag"}') })

  // A call held back for a rule and for a required section; an injected section; a conflict's line.
  await texts(agent, { rules: ["rules/release/owner-authorizes"], sections: ["skills/i121-release/publishing"], enforced: ["rules/release/owner-authorizes"], blocked: ["skills/i121-release/publishing"] })
  await texts(agent, { inject: ["skills/i121-release/versions"] })
  const pair = ((await asOwner(base(), "/v1/conflicts")).body.conflicts as { id: string }[])[0]!
  await texts(agent, { rules: ["rules/tools/use-npm", "rules/tools/use-pnpm"], conflicts: [pair.id] })
  // Two lookups. The first section cites nothing. The second is read in a new context, so the rule it cites comes as text.
  await find(agent, { path: "skills/i121-release/publishing" })
  await manifest(agent, [], true)
  await find(agent, { path: "skills/i121-release/before-you-tag" })
  c = await counted()
  expect(c.get("rule_enforce")).toMatchObject({ requests: 1, tokens: tokens("[MASP rule] rules/release/owner-authorizes: Every release needs the owner's authorization.") })
  expect(c.get("skill_block")).toMatchObject({ requests: 1 })
  expect(c.get("rule_trigger")).toMatchObject({ requests: 3 })
  expect(c.get("registry_conflict")).toMatchObject({ requests: 1 })
  expect(c.get("registry_conflict")!.tokens).toBeGreaterThan(40)
  // Three reads: one injected, two served by the lookup; one of them carried the text of the rule it cites.
  expect(c.get("skill_read")).toMatchObject({ requests: 3 })
  expect(c.get("skill_cite")).toEqual({ condition: "skill_cite", requests: 1, tokens: tokens("A release tag is the version in package.json.") })
  expect(c.get("rule_always")).toMatchObject({ requests: 2 })
  // The new context's first action comes before any task was stated: the one task line. Then the task is stated, once.
  await texts(agent, { stated: true })
  await find(agent, { task: "cut the release", keywords: ["tag", "publish"] })
  expect((await texts(agent, { stated: true })).body).toMatchObject({ stated: true })
  c = await counted()
  expect(c.get("task_nudge")).toEqual({ condition: "task_nudge", requests: 1, tokens: tokens(TASK_STEP) })
  expect(c.get("task_find")).toMatchObject({ requests: 1 })
  expect(c.get("task_find")!.tokens).toBeGreaterThan(20)

  // The same session with the current tool list (§7.8). In a new context the section's action serves its skill whole,
  // the turn's end asks once for the report, a compaction brings the skill back as a card, and the report is counted.
  expect((await register(TOOLS_CONTRACT)).status).toBeLessThan(300)
  await manifest(agent, [], true)
  const before = (await counted()).get("skill_resume")?.requests ?? 0
  const served = await texts(agent, { sections: ["skills/i121-release/before-you-tag"] }) as { body: { wholes?: Record<string, string> } }
  expect(served.body.wholes).toEqual({ "skills/i121-release/before-you-tag": "skills/i121-release" })
  expect(((await texts(agent, { ending: true })) as { body: { remind?: string } }).body.remind).toBe(REPORT_REMIND)
  expect(((await texts(agent, { ending: true })) as { body: { remind?: string } }).body.remind).toBeUndefined()
  await manifest(agent, [], true)
  await find(agent, { report: { skills: [{ skill: "skills/i121-release", read: true, used: "yes", why: "it named the changelog check", update: "not_needed" }] } })
  c = await counted()
  expect(c.get("skill_whole")).toMatchObject({ requests: 1 })
  expect(c.get("skill_whole")!.tokens).toBeGreaterThan(tokens("Check the changelog."))
  expect(c.get("skill_remind")).toEqual({ condition: "skill_remind", requests: 1, tokens: tokens(REPORT_REMIND) })
  expect(c.get("skill_resume")!.requests).toBe(before + 1)
  expect(c.get("skill_report")).toMatchObject({ requests: 1 })
  expect([...c.keys()].sort()).toEqual([...REGISTRY_CONDITIONS].sort())

  // The owner's report shows each condition, and only the owner reads it.
  const report = await owner<UsageConditions>("/v1/usage/conditions?period=1h&group=condition")
  for (const condition of REGISTRY_CONDITIONS) expect(report.rows.find((r) => r.condition === condition), condition).toMatchObject({ requests: c.get(condition)!.requests, tokens: c.get(condition)!.tokens })
  expect((await fetch(`${base()}/v1/usage/conditions?period=1h&group=condition`, { headers: authHeaders(base(), agent.agent, "claude-code") })).status).toBe(403)
})
