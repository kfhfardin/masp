import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { TASK_CALL } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { attemptOf, ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §6.3 to §6.5 on every host (I113, approved by the owner on 2026-12-24): rules reach an Agent when their case
// comes up and bind as constraints and verifications, and no Agent is given them all (D7, D16). The files are in the
// project's `.agents/rules`, which no host reads: MASP catalogues them at the session's start, the owner confirms them,
// and from then on the same rule reaches the model the same way on OpenCode, Claude Code and Codex.
const BULK = 300
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

function seedRules(project: string): void {
  const rule = (path: string, title: string, when: string, body: string, more = "") => write(project, `.agents/rules/${path}.md`, ruleFile(title, when, body, more))
  rule("always/no-credentials", "No credentials in messages", "when: always", "Never put a credential in a message, a field or a commit.")
  rule("always/ask-before-delete", "Ask before deleting", "when: always", "Ask your user before you delete anything you did not create in this session.")
  for (let i = 0; i < BULK; i++) rule(`bulk/case-${String(i).padStart(3, "0")}`, `Bulk case ${i}`, `when:\n  commands: ["bulk-tool-${i} *"]`, `The text of bulk rule ${i}, which only its own case should ever bring into a context.`)
  rule("release/tag-check", "Tags match the package", 'when:\n  commands: ["git tag v*"]', "A release tag is the version in package.json, with a leading v.", "verify: The tag you made matches the version in package.json.\n")
  rule("release/owner-authorizes", "The owner authorizes every release", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's separate authorization.", "enforce: once\n")
  // Four rules for one command: the narrower pattern first, three as text and the fourth by its path.
  rule("deploy/a-prod-eu", "Deploy to prod EU", 'when:\n  commands: ["deploy-tool prod eu*"]', "In prod EU, deploy one zone at a time.")
  rule("deploy/b-prod", "Deploy to prod", 'when:\n  commands: ["deploy-tool prod*"]', "In prod, deploy only from the main branch.")
  rule("deploy/c-any", "Deploying", 'when:\n  commands: ["deploy-tool *"]', "Say in the board what you deploy before you deploy it.")
  rule("deploy/d-any", "Deploy logs", 'when:\n  commands: ["deploy-*"]', "Keep the deploy log until the next release.")
  rule("data/migrations", "Migrations are reversible", 'when:\n  words: ["migration*"]', "Every database migration has a tested way back.")
  write(project, ".claude/skills/release-npm/SKILL.md", skillFile("release-npm", "# Release to npm\nThree steps.\n\n## Before you tag\nThis follows `rule:release/owner-authorizes`.\n\n## Publishing\nRun the dry run first."))
  // A skill that is only a title above its sections (soak, 2026-12-27): its own place still answers.
  write(project, ".claude/skills/zone-guide/SKILL.md", skillFile("zone-guide", "# Zone guide\n\n## Zones\nDeploy one zone at a time.\n\n## Rollback\nRoll back the last zone first."))
}

for (const h of harnesses) it.skipIf(!h.available())(`I113 [${h.platform}]: rules reach an agent when their case comes up, as constraints and verifications, and never all of them`, async () => {
  const rig: Rig = await h.open()
  const attempt = attemptOf(rig)
  const server = await startServer()
  try {
    seedRules(rig.projectA)
    // A session the host had before MASP's adapter started (as with `opencode run`, a restart or an upgrade): registered by
    // backfill, it must still be given the rules at its next context (soak, 2026-12-27).
    const [old] = await rig.seed([{ title: "I113 earlier session", directory: rig.projectA }])
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I113 rules", rig.projectA)
    const agentOf = async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    await waitFor(async () => Boolean(await agentOf()), 20_000, "the session registered")
    const agent = (await agentOf())!.agent_id
    // What the host's model was given: printed by the hook where the host has one, read from its request otherwise.
    // (OpenCode shows its whole request, as JSON: the text inside it has its quotes and line ends escaped.)
    const plain = (body: string) => body.startsWith("{") ? body.replaceAll(String.fromCharCode(92) + "\"", "\"").replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10)) : body
    const seen = async (out: string | undefined) => plain(out ?? (await rig.modelContext(s, agent)) ?? "")

    // The start catalogue took every rule file as a proposal: catalogued, shown to the owner, in force for nobody.
    // (OpenCode has no hook at a session's opening: its plugin catalogues at the session's first request.)
    await rig.prompt(s, "start the work")
    type Listed = { id: string; path: string; confirmed_revision: string | null; proposal: unknown }
    const rules = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as Listed[]
    await waitFor(async () => (await rules()).length === BULK + 9, 60_000, "every rule file catalogued")
    expect((await rules()).every((r) => r.confirmed_revision === null && r.proposal)).toBe(true)
    expect((await attempt(s, "command", "git tag v1.2.3")).given).toBe("")
    for (const r of await rules()) expect((await asOwner(server.baseUrl, `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)

    // A new context: only the rules that apply to everything, and one line counting the rest.
    const compacted = await rig.compact(s)
    const block = h.activeHookDelivery ? await seen(compacted) : await seen(await rig.prompt(s, "after the compaction"))
    expect(block).toContain("- rules/always/no-credentials (No credentials in messages): Never put a credential in a message, a field or a commit.")
    expect(block).toContain("- rules/always/ask-before-delete (Ask before deleting): Ask your user before you delete anything")
    expect(block).toContain(`${BULK + 7} more rules apply to specific cases. MASP gives you each one when its case comes up. ${TASK_CALL}`)
    expect(block).not.toContain("The text of bulk rule")
    expect(block).not.toContain("A release tag is the version")
    expect(block).toContain("MASP rules are the boundaries this MainSpace's owner has set")
    // A host that ships skills of its own (Codex) has them catalogued too, so only this one is named here.
    expect(block).toMatch(/skills: [0-9]+ under [^.]*release-npm/)

    // The case comes up: the rule's text at the tail, once in this context. A command nothing applies to gets nothing.
    await rig.prompt(s, "tag the release")
    const tagged = await attempt(s, "command", "git tag v1.2.3")
    expect(tagged).toEqual({ held: false, given: "[MASP rule] rules/release/tag-check: A release tag is the version in package.json, with a leading v." })
    expect((await attempt(s, "command", "git tag v1.2.4")).given).toBe("")
    expect(await attempt(s, "command", "ls -la")).toEqual({ held: false, given: "" })

    // Several rules for one command: the narrower pattern first, three as text, the fourth named by its path.
    const deployed = (await attempt(s, "command", "deploy-tool prod eu-west")).given
    expect(deployed.split("\n")).toEqual([
      "[MASP rule] rules/deploy/a-prod-eu: In prod EU, deploy one zone at a time.",
      "[MASP rule] rules/deploy/b-prod: In prod, deploy only from the main branch.",
      "[MASP rule] rules/deploy/c-any: Say in the board what you deploy before you deploy it.",
      '[MASP] More rules apply to this: rules/deploy/d-any. Read one: masp_tool_find {path: "rules/deploy/d-any"}',
    ])

    // A rule with `verify` is handed over once when its turn is about to end, and the turn then ends.
    // Claude Code and Codex hold the turn's end back with it, once. OpenCode has no such hook: its plugin queues it as one
    // message when the turn in which the case came up has ended.
    const VERIFY = "[MASP] Before you finish, verify: rules/release/tag-check: The tag you made matches the version in package.json."
    const end = await rig.finishTurn(s)
    if (end) {
      expect(end).toEqual({ blocked: true, reason: VERIFY })
      expect(await rig.finishTurn(s, true)).toEqual({ blocked: false })
    } else {
      await waitFor(async () => (await rig.modelInputs(s)).some((text) => plain(text).includes(VERIFY)), 30_000, "the verification queued at the turn's end")
      expect((await rig.modelInputs(s)).filter((text) => plain(text).includes(VERIFY))).toHaveLength(1)
    }

    // `enforce: once`: the first matching call is refused with the rule as the reason; the second runs.
    await rig.prompt(s, "publish it")
    const refused = await attempt(s, "command", "npm publish --tag next")
    expect(refused).toEqual({ held: true, given: "[MASP rule] rules/release/owner-authorizes: Every release needs the owner's separate authorization." })
    expect(await attempt(s, "command", "npm publish --tag next")).toEqual({ held: false, given: "" })

    // When a task arrives, the rules whose words it says.
    expect(await seen(await rig.prompt(s, "now plan the database migration for the orders table"))).toContain("[MASP rule] rules/data/migrations: Every database migration has a tested way back.")

    // A served section carries the rule it cites: by its path here, because this context already holds its text.
    const section = await rig.callTool(s, "masp_tool_find", { path: "skills/release-npm/before-you-tag" }) as { section: { rules: unknown[]; rule_paths: string[] } }
    expect(section.section).toMatchObject({ rules: [], rule_paths: ["rules/release/owner-authorizes"] })

    // After a compaction nothing of it is in the context any more: the rule and the cited rule's text come again.
    await rig.compact(s)
    await rig.prompt(s, "tag the next release")
    expect((await attempt(s, "command", "git tag v1.3.0")).given).toBe("[MASP rule] rules/release/tag-check: A release tag is the version in package.json, with a leading v.")
    const reread = await rig.callTool(s, "masp_tool_find", { path: "skills/release-npm/before-you-tag" }) as { section: { rules: { path: string; text: string }[] } }
    expect(reread.section.rules).toEqual([{ path: "rules/release/owner-authorizes", title: "The owner authorizes every release", text: "Every release needs the owner's separate authorization." }])

    // The owner sees how often each rule was delivered, verified and held back.
    await rig.finishTurn(s)
    const counts = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as { path: string; delivered: number; verified: number; enforced: number }[]
    await waitFor(async () => (await counts()).find((r) => r.path === "release/tag-check")?.verified === 2, 30_000, "both verifications counted")
    const counted = await counts()
    expect(counted.find((r) => r.path === "release/tag-check")).toMatchObject({ delivered: 2, verified: 2 })
    expect(counted.find((r) => r.path === "release/owner-authorizes")).toMatchObject({ enforced: 1 })
    expect(counted.find((r) => r.path === "bulk/case-007")).toMatchObject({ delivered: 0 })

    // A skill that is only a title above its sections lists them at its own place, so a pointer to it never misses.
    expect(await rig.callTool(s, "masp_tool_find", { path: "skills/zone-guide" })).toMatchObject({ kind: "list", path: "skills/zone-guide", items: [{ path: "skills/zone-guide/rollback" }, { path: "skills/zone-guide/zones" }] })

    // The session that was there before the adapter started gets the same rules at its next context.
    const oldAgent = await (async () => { await waitFor(async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === old!.id), 20_000, "the earlier session backfilled"); return ((await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === old!.id) as { agent_id: string }).agent_id })()
    // Its next context: a compaction where the host hands the block in at once; elsewhere its first request in this process.
    const oldBlock = plain((h.activeHookDelivery ? await rig.compact(old!) : await rig.prompt(old!, "back to the earlier work")) ?? (await rig.modelContext(old!, oldAgent)) ?? "")
    expect(oldBlock).toContain("- rules/always/no-credentials (No credentials in messages): Never put a credential in a message, a field or a commit.")
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
