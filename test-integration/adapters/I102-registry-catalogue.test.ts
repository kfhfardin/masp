import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §9.1 on every host (I102, approved by the owner on 2026-12-24): every agent's rules and skills reach every
// agent, cheaply and without duplicates. One host's session finds the files in its folders and tells MainSpace; an
// agent on another host, which never saw those files, reads the same sections through masp_tool_find. A project
// folder's entry stays in that space; a user folder's entry is every agent's.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const SHARED = skillFile("i102-shared", [
  "# Shipping", "How we ship.", "",
  "## Cutting a release", '<!-- masp: when.tasks ["release"] -->', "Cut the release from a clean main, never from a feature branch.", "",
  "## Announcing", "Post the changelog in the team channel after the release is out.",
].join("\n"))
const PROJECT = skillFile("i102-project", "# This project\nOnly this project builds with the turbo cache.")

const available = harnesses.filter((h) => h.available())
for (const [i, finder] of available.entries()) {
  const reader = available[(i + 1) % available.length]!
  describe.skipIf(reader === finder)(`[${finder.platform} finds, ${reader.platform} reads]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig

    beforeAll(async () => {
      own = await finder.open()
      other = await reader.open()
      // The finder's user has the same skill in two folders; the reader's user has a copy of it too. Its project has one
      // skill and one rule of its own.
      write(own.home, ".agents/skills/i102-shared/SKILL.md", SHARED)
      write(own.home, ".claude/skills/i102-shared/SKILL.md", SHARED)
      write(other.home, ".agents/skills/i102-shared/SKILL.md", SHARED)
      write(own.projectA, ".agents/skills/i102-project/SKILL.md", PROJECT)
      write(own.projectA, ".agents/rules/build/use-the-cache.md", ruleFile("Use the cache", 'when:\n  commands: ["turbo build*"]', "Build with the cache on."))
      server = await startServer()
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
    }, 240_000)
    afterAll(async () => {
      await server?.stop()
      await own?.close()
      await other?.close()
    })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    type Skill = { id: string; name: string; scope: string; revisions: number }
    const skills = async () => (await asOwner(server.baseUrl, "/v1/skills")).body.skills as Skill[]
    const detail = async (id: string) => (await asOwner(server.baseUrl, `/v1/skills/${id}`)).body as { revisions: { id: string; state: string; author_agent: string }[]; sources: { platform: string; path: string; revision_id: string; seen_at: number }[] }

    it("I102: one host's start catalogues what its folders hold, once; an agent on another host reads it by task, by path and by search", async () => {
      const finding = await own.openSession("I102 finder", own.projectA)
      await waitFor(async () => Boolean(await agentOf(finding)), 20_000, "the finder registered")
      await own.prompt(finding, "start")
      await waitFor(async () => ["i102-shared", "i102-project"].every(async (n) => (await skills()).some((k) => k.name === n)) && (await skills()).filter((k) => k.name.startsWith("i102-")).length === 2, 30_000, "both skills catalogued")
      const finderID = (await agentOf(finding))!.agent_id

      // A user folder's skill is every agent's, a project folder's its space's. Two folders with the same text are one
      // entry, with both folders as its sources.
      const shared = (await skills()).find((k) => k.name === "i102-shared")!, project = (await skills()).find((k) => k.name === "i102-project")!
      expect(shared).toMatchObject({ scope: "all", revisions: 1 })
      expect(project).toMatchObject({ scope: "space", revisions: 1 })
      const first = await detail(shared.id)
      expect(first.revisions).toMatchObject([{ state: "current", author_agent: finderID }])
      expect(first.sources.filter((x) => x.platform === finder.platform).map((x) => x.path.replace(/\\/g, "/")).sort()).toEqual([`${own.home.replace(/\\/g, "/")}/.agents/skills/i102-shared`, `${own.home.replace(/\\/g, "/")}/.claude/skills/i102-shared`].sort())
      // The rule file is a proposal, with its author; nobody is bound by it.
      const rules = (await asOwner(server.baseUrl, "/v1/rules")).body.rules as { path: string; confirmed_revision: string | null; proposal: { author_agent: string } | null }[]
      expect(rules.find((r) => r.path === "build/use-the-cache")).toMatchObject({ confirmed_revision: null, proposal: { author_agent: finderID } })

      // An unchanged second start: MainSpace sees the copies again (its manifest arrived) and makes no revision of them.
      // (That no text crosses the wire then is what the manifest's answer decides: the unit test `catalogue`.)
      const seenBefore = Math.max(...first.sources.map((x) => x.seen_at))
      await own.compact(finding)
      await own.prompt(finding, "go on")
      await waitFor(async () => (await detail(shared.id)).sources.filter((x) => x.platform === finder.platform).every((x) => x.seen_at > seenBefore), 30_000, "the second start's manifest")
      expect((await skills()).filter((k) => k.name.startsWith("i102-")).map((k) => k.revisions)).toEqual([1, 1])
      expect((await detail(shared.id)).sources.filter((x) => x.platform === finder.platform)).toHaveLength(2)

      // The other host: its own copy of the same text is the same entry, with its folder as one more source.
      const reading = await other.openSession("I102 reader", other.projectA)
      await waitFor(async () => Boolean(await agentOf(reading)), 20_000, "the reader registered")
      await other.prompt(reading, "start")
      await waitFor(async () => (await detail(shared.id)).sources.some((x) => x.platform === reader.platform), 30_000, "the reader's copy noted")
      const both = await detail(shared.id)
      expect(both.revisions).toHaveLength(1)
      expect(both.sources.find((x) => x.platform === reader.platform)).toMatchObject({ revision_id: first.revisions[0]!.id })
      expect((await skills()).filter((k) => k.name === "i102-shared")).toHaveLength(1)

      // It reads the section by task, by path and by search, each in one call.
      const byTask = await other.callTool(reading, "masp_tool_find", { path: "skills", task: "release" }) as { kind: string; section?: { path: string; text: string } }
      expect(byTask).toMatchObject({ kind: "task", section: { path: "skills/i102-shared/cutting-a-release", text: expect.stringContaining("from a clean main") } })
      const byPath = await other.callTool(reading, "masp_tool_find", { path: "skills/i102-shared/announcing" }) as { kind: string; section: { text: string } }
      expect(byPath).toMatchObject({ kind: "section", section: { text: expect.stringContaining("team channel") } })
      const bySearch = await other.callTool(reading, "masp_tool_find", { path: "skills", query: "where do I post the changelog after a release" }) as { kind: string; confident: boolean; section?: { path: string } }
      expect(bySearch).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i102-shared/announcing" } })
      // The top of the tree names both branches.
      expect((await other.callTool(reading, "masp_tool_find", {}) as { children: { path: string }[] }).children.map((c) => c.path)).toEqual(expect.arrayContaining(["rules", "skills"]))

      // The project's own skill reaches its space only: the finder reads it, the reader in another project does not.
      expect(await own.callTool(finding, "masp_tool_find", { path: "skills/i102-project" })).toMatchObject({ kind: "section", section: { text: expect.stringContaining("turbo cache") } })
      expect(await other.callTool(reading, "masp_tool_find", { path: "skills/i102-project" })).toMatchObject({ error: "NOT_FOUND" })
    }, 240_000)
  })
}
