import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §4.4 and §9.1 on every host (I120, approved by the owner on 2026-12-24): the folder watch. A rule or skill file
// changed on disk outside any tool call (an editor, a pull) is seen by no hook. While a session is open the adapter
// worker catalogues it within five seconds, for that session's Agent, with no new session and no tool call; a skill
// folder that goes away is marked absent where it was.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
type Rule = { path: string; proposal: { text: string } | null }
type Skill = { id: string; name: string; revisions: number }
type Source = { platform: string; path: string; seen_at: number; absent_at: number | null }

for (const h of harnesses) it.skipIf(!h.available())(`I120 [${h.platform}]: a file changed outside a tool call is catalogued by the worker within five seconds, and a folder that goes away is marked absent`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  const base = server.baseUrl
  try {
    const p = rig.projectA
    write(p, ".agents/rules/build/lint-first.md", ruleFile("Lint first", 'when:\n  commands: ["npm run build*"]', "Lint before you build."))
    write(p, ".agents/skills/i120-release/SKILL.md", skillFile("i120-release", "# Releasing\n\n## Tagging\nTag the commit.\n"))
    write(p, ".agents/skills/i120-old/SKILL.md", skillFile("i120-old", "# The old way\nHow it was done.\n"))
    await rig.install(base)
    const s: HostSession = await rig.openSession("I120 watch", p)
    const agents = async () => (await get(base, "/v1/agents?limit=200")).json.agents as { agent_id: string; host_session_id: string }[]
    await waitFor(async () => (await agents()).some((a) => a.host_session_id === s.id), 20_000, "the session registered")
    const agent = (await agents()).find((a) => a.host_session_id === s.id)!.agent_id
    await rig.prompt(s, "start")
    const rules = async () => (await asOwner(base, "/v1/rules")).body.rules as Rule[]
    const skills = async () => (await asOwner(base, "/v1/skills")).body.skills as Skill[]
    const skill = async (name: string) => (await skills()).find((k) => k.name === name)
    const sources = async (name: string) => (await asOwner(base, `/v1/skills/${(await skill(name))!.id}`)).body.sources as Source[]
    const checks = async () => ((await asOwner(base, "/v1/rules/checks")).body.agents as { agent_id: string; run: number }[]).find((a) => a.agent_id === agent)?.run ?? 0
    // The session's own start catalogued what was there.
    await waitFor(async () => (await rules()).some((r) => r.path === "build/lint-first") && (await skills()).filter((k) => k.name.startsWith("i120-")).length === 2, 30_000, "the start catalogue")
    await rig.finishTurn(s)
    const before = { agents: (await agents()).length, checks: await checks() }

    // The worker's watch, as the watcher runs it all the time. It is up once it has looked at the folders it sees for
    // the first time, which MainSpace notes as a new sighting of each copy.
    const launched = Date.now()
    const watching = rig.watchFolders(base, 45)
    await waitFor(async () => (await sources("i120-old")).some((c) => c.seen_at > launched), 20_000, "the watch's first look")

    // An editor writes a new rule file. No hook runs; the worker catalogues it as the proposal it is.
    write(p, ".agents/rules/build/no-force.md", ruleFile("No force push", 'when:\n  commands: ["git push --force*"]', "Never force-push a shared branch."))
    await waitFor(async () => (await rules()).find((r) => r.path === "build/no-force")?.proposal?.text === "Never force-push a shared branch.", 5_000, "the new rule file catalogued within five seconds")

    // A pull changes a skill and adds a reference file to it: one new revision of the whole folder.
    write(p, ".agents/skills/i120-release/SKILL.md", skillFile("i120-release", "# Releasing\n\n## Tagging\nTag the commit.\n\n## Publishing\nRun the dry run first. See [the steps](reference/steps.md).\n"))
    write(p, ".agents/skills/i120-release/reference/steps.md", "1. Build.\n2. Publish.\n")
    await waitFor(async () => (await skill("i120-release"))?.revisions === 2, 5_000, "the changed skill catalogued within five seconds")
    await new Promise((r) => setTimeout(r, 3_000))
    expect((await skill("i120-release"))!.revisions).toBe(2)

    // A skill folder goes away: its copy is marked absent where it was, and nothing else changes.
    expect((await sources("i120-old")).every((c) => c.absent_at === null)).toBe(true)
    rmSync(join(p, ".agents/skills/i120-old"), { recursive: true })
    await waitFor(async () => { const copies = await sources("i120-old"); return copies.length > 0 && copies.every((c) => c.absent_at !== null) }, 5_000, "the removed folder marked absent within five seconds")
    expect((await skill("i120-old"))!.revisions).toBe(1)
    expect((await sources("i120-release")).every((c) => c.absent_at === null)).toBe(true)

    // No new session and no tool call did this.
    expect((await agents()).length).toBe(before.agents)
    expect(await checks()).toBe(before.checks)
    const done = await watching
    expect(done.code, done.out).toBe(0)
    expect((JSON.parse(done.out.trim().split("\n").pop()!) as { sent: number }).sent).toBeGreaterThanOrEqual(4)

    // With the registry switched off for the worker, it looks at nothing.
    write(p, ".agents/rules/build/late.md", ruleFile("Late", "when: always", "Written while the watch is off."))
    const off = await rig.watchFolders(base, 4, { MASP_LIBRARY: "off" })
    expect(JSON.parse(off.out.trim().split("\n").pop()!)).toEqual({ sent: 0 })
    expect((await rules()).some((r) => r.path === "build/late")).toBe(false)
  } finally {
    await rig.close()
    await server.stop()
  }
}, 240_000)
