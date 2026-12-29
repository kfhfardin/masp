import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { attemptOf, find, ruleFile, skillFile, upload, type Who } from "../helpers/library.js"

// LLD 17 §9.2 (I107, approved by the owner on 2026-12-24): precedence first, then the user. A conflict of equal standing
// goes to the user once, through the agent that met it, and the answer holds for every agent on every host (D9). MASP
// never picks between two rules, and no model session is started to pick for it.
const NPM = "In this project install every dependency with npm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const PNPM = "In this project install every dependency with pnpm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const SETTLED = "Use pnpm. The npm rule does not apply. (Settled by the user.)"
const INSTALLS = 'when:\n  commands: ["* install*"]'
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const R = (path: string, text: string) => `[MASP rule] ${path}: ${text}`

const available = harnesses.filter((h) => h.available())
for (const [i, first] of available.entries()) {
  const second = available[(i + 1) % available.length]!
  describe.skipIf(first === second)(`[${first.platform} meets it, ${second.platform} meets it too]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig

    beforeAll(async () => {
      own = await first.open()
      other = await second.open()
      // The user's own rules, for every agent: two that say nearly the same and tell an agent different things.
      write(own.home, ".agents/rules/tools/use-npm.md", ruleFile("Use npm", INSTALLS, NPM))
      write(own.home, ".agents/rules/tools/use-pnpm.md", ruleFile("Use pnpm", INSTALLS, PNPM))
      // Precedence, where nobody is asked: a project's rule at the place of the user's rule, and a rule beside a skill section.
      write(own.home, ".agents/rules/style/quotes.md", ruleFile("Quotes", 'when:\n  commands: ["fmt *"]', "Use double quotes."))
      write(own.projectA, ".agents/rules/style/quotes.md", ruleFile("Quotes here", 'when:\n  commands: ["fmt *"]', "In this project use single quotes."))
      write(own.projectA, ".agents/skills/i107-fmt/SKILL.md", skillFile("i107-fmt", '# Formatting\n\n## Running it\n<!-- masp: when.commands ["fmt *"] -->\nRun it on changed files only.'))
      server = await startServer()
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
    }, 240_000)
    afterAll(async () => {
      await server?.stop()
      await own?.close()
      await other?.close()
    })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string; handle: string } | undefined
    type Conflict = { id: string; kind: string; a: string; b: string; found: string; state: string; asker: string | null; settlement: string | null }
    const conflicts = async () => (await asOwner(server.baseUrl, "/v1/conflicts")).body.conflicts as Conflict[]
    const rules = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as { id: string; path: string; proposal: unknown }[]
    const confirmAll = async (carriedBy?: string) => { for (const r of (await rules()).filter((x) => x.proposal)) expect((await asOwner(server.baseUrl, `/v1/rules/${r.id}/confirm`, carriedBy ? { carried_by: carriedBy } : {})).status).toBe(200) }

    it("I107: precedence settles what it can; two rules of equal standing go to one asker, and the user's answer holds on every host until it is blocked", async () => {
      const a = await own.openSession("I107 first", own.projectA)
      await waitFor(async () => Boolean(await agentOf(a)), 20_000, "the first agent registered")
      await own.prompt(a, "start")
      await waitFor(async () => (await rules()).length === 4, 30_000, "the rule files catalogued")
      await confirmAll()
      const A = (await agentOf(a))!
      const context = async (rig: Rig, s: HostSession, words: string) => { await rig.compact(s); await rig.prompt(s, words) }

      // The two rules were marked when the second came into force. No agent has met them yet, so nobody is asking.
      const marked = (await conflicts())[0]!
      expect(await conflicts()).toHaveLength(1)
      expect(marked).toMatchObject({ kind: "rules", found: "marked", state: "open", asker: null })
      expect([marked.a, marked.b].sort()).toEqual(["rules/tools/use-npm", "rules/tools/use-pnpm"])
      const ask = `[MASP] ${marked.a} and ${marked.b} may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then write the answer as a rule in .agents/rules/settled/ with "settles: [${marked.a}, ${marked.b}]".`

      // Precedence, with nobody asked: the project's rule stands in the place of the user's, and a rule and a skill
      // for the same command come together, the rule as text and the skill whole (§7.8).
      await context(own, a, "format and install")
      const together = (await attemptOf(own)(a, "command", "fmt src")).given
      expect(together.split("\n")[0]).toBe(R("rules/style/quotes", "In this project use single quotes."))
      expect(together).toContain("[MASP skill] skills/i107-fmt applies to this action, whole:")
      expect(together).toContain("Run it on changed files only.")
      expect(together).not.toContain("Use double quotes.")
      expect((await conflicts()).map((c) => c.state)).toEqual(["open"])

      // The first agent meets the pair: both rules together, with the one line, once. It is now the asker.
      expect(await attemptOf(own)(a, "command", "npm install")).toEqual({ held: false, given: [R("rules/tools/use-npm", NPM), R("rules/tools/use-pnpm", PNPM), ask].join("\n") })
      expect((await attemptOf(own)(a, "command", "npm install left-pad")).given).toBe("")
      expect((await conflicts())[0]).toMatchObject({ state: "asking", asker: A.handle })

      // An agent on another host meets the same pair inside the half hour: it is told who is asking, and does not ask.
      const b = await other.openSession("I107 second", other.projectA)
      await waitFor(async () => Boolean(await agentOf(b)), 20_000, "the second agent registered")
      await other.prompt(b, "start")
      await context(other, b, "install")
      expect(await attemptOf(other)(b, "command", "pnpm install")).toEqual({ held: false, given: [R("rules/tools/use-npm", NPM), R("rules/tools/use-pnpm", PNPM), `[MASP] ${marked.a} and ${marked.b} may conflict. ${A.handle} is asking its user about this; until it is settled, do what both allow.`].join("\n") })
      expect((await conflicts())[0]).toMatchObject({ state: "asking", asker: A.handle })

      // The first agent's user answers. The agent writes the answer as a rule among the user's rules and carries the
      // confirmation: a settlement, which is in force for every agent.
      write(own.home, ".agents/rules/settled/package-manager.md", ruleFile("Package manager", "settles: [rules/tools/use-npm, rules/tools/use-pnpm]", SETTLED, "holds: rules/tools/use-pnpm\n"))
      await context(own, a, "the user said pnpm")
      await waitFor(async () => (await rules()).some((r) => r.path === "settled/package-manager" && r.proposal), 30_000, "the settlement catalogued")
      await confirmAll(A.agent_id)
      expect((await conflicts())[0]).toMatchObject({ state: "settled", settlement: "rules/settled/package-manager" })

      // From then on, on both hosts: the settlement first, then the rule it lets stand; the other rule is not delivered,
      // and nobody is asked again.
      const settled = [R("rules/settled/package-manager", SETTLED), R("rules/tools/use-pnpm", PNPM)].join("\n")
      await context(own, a, "install again")
      expect(await attemptOf(own)(a, "command", "npm install")).toEqual({ held: false, given: settled })
      await context(other, b, "install again")
      expect(await attemptOf(other)(b, "command", "pnpm install")).toEqual({ held: false, given: settled })

      // The owner blocks the settlement: the conflict is open again, and the next agent that meets it is asked.
      const settlement = (await rules()).find((r) => r.path === "settled/package-manager")!
      expect((await asOwner(server.baseUrl, `/v1/rules/${settlement.id}/block`, {})).status).toBe(200)
      expect((await conflicts())[0]).toMatchObject({ state: "open", asker: null, settlement: null })
      await context(other, b, "install once more")
      expect((await attemptOf(other)(b, "command", "pnpm install")).given).toBe([R("rules/tools/use-npm", NPM), R("rules/tools/use-pnpm", PNPM), ask].join("\n"))

      // The owner settles it without any agent: the answer is a settlement rule of the owner's own, in force at once.
      expect((await asOwner(server.baseUrl, `/v1/conflicts/${marked.id}/settle`, { text: "Use npm here.", holds: "rules/tools/use-npm" })).body).toMatchObject({ ok: true })
      const byOwner = (await conflicts())[0]!
      expect(byOwner).toMatchObject({ state: "settled" })
      await context(own, a, "install a last time")
      expect(await attemptOf(own)(a, "command", "npm install")).toEqual({ held: false, given: [R(byOwner.settlement!, "Use npm here."), R("rules/tools/use-npm", NPM)].join("\n") })

      // No model session was started for any of it.
      expect(own.portRuns()).toEqual([])
      expect(other.portRuns()).toEqual([])
    }, 420_000)
  })
}

// Two skills (LLD 17 §9.2 step 4, §9.3), on the server alone: a copy that is not a revision of the current one is a
// conflict that changes nothing, and it is settled by an agent changing the skill, which every agent may do.
it("I107: two copies of a skill that differ are a conflict, settled by the agent that changes the skill on its user's answer", async () => {
  const server = await startServer()
  try {
    const space = "C:/src/i107"
    const claude: Who = { base: server.baseUrl, platform: "claude-code", agent: await registerAgent(server.baseUrl, "claude-code", "i107-claude", space) }
    const codex: Who = { base: server.baseUrl, platform: "codex", agent: await registerAgent(server.baseUrl, "codex", "i107-codex", space) }
    const opencode: Who = { base: server.baseUrl, platform: "opencode", agent: await registerAgent(server.baseUrl, "opencode", "i107-opencode", space) }
    const notes = (body: string) => ({ kind: "skill" as const, scope: "space" as const, key: "i107-notes", text: skillFile("i107-notes", `# Notes\n${body}`) })
    const conflicts = async () => (await asOwner(server.baseUrl, "/v1/conflicts")).body.conflicts as { kind: string; a: string; state: string; found: string }[]
    // An exact duplicate on another host is the same entry. A different text under the same name, from a host whose copy
    // MainSpace never saw, is not a revision of it: a conflict, which changes nothing.
    expect((await upload(claude, [notes("Write them from the merged pull requests.")])).body.results).toMatchObject([{ outcome: "current" }])
    expect((await upload(codex, [notes("Write them from the merged pull requests.")])).body.results).toMatchObject([{ outcome: "unchanged" }])
    expect(await conflicts()).toEqual([])
    expect((await upload(opencode, [notes("Write them from the commit log.")])).body.results).toMatchObject([{ outcome: "conflict" }])
    expect(await conflicts()).toMatchObject([{ kind: "skills", a: "skills/i107-notes", state: "open", found: "met" }])
    expect((await find(claude, { path: "skills/i107-notes" })).body.section.text).toContain("merged pull requests")
    // The agent's user answers; the agent changes the skill, and that revision is the answer.
    expect((await upload(opencode, [{ ...notes("Write them from the merged pull requests, and link each one."), written: true }])).body.results).toMatchObject([{ outcome: "current" }])
    expect(await conflicts()).toMatchObject([{ state: "settled" }])
    expect((await find(claude, { path: "skills/i107-notes" })).body.section.text).toContain("link each one")
  } finally { await server.stop() }
}, 60_000)
