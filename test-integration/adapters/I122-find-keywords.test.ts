import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, post, registerBody, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { find, skillFile } from "../helpers/library.js"

// LLD 17 §8.2 on every host (I122, approved by the owner on 2026-12-25): the keywords are what makes search good, so
// they have to arrive from every host. An agent asks in its own words, which are seldom the words of the section it
// wants; the words that section would hold go beside the sentence as `keywords`. The same call gives the same answer
// through OpenCode's own tool and through the relays of Claude Code and Codex.
const SKILL = skillFile("i122-database", [
  "# The database", "How this project's database is kept.", "",
  "## Taking a copy", "Dump every table into an archive with the nightly job and keep thirty archives.", "",
  "## Retrying", "A request that lost its connection is sent again twice and then reported.", "",
  "## Planning", "A plan that lost its ticket is written again once and then reviewed.", "",
  "## Indexes", "Build an index concurrently and never inside a transaction.",
].join("\n"))
// The sentence: none of its words is in the section it is after. Two other sections hold one of its
// words, the same one, so neither leads the other: how rare a word is depends on every skill MainSpace holds, and a host
// may bring its own (Codex 0.177.1 brings seven).
const QUESTION = "how do I save everything so nothing is lost"
const KEYWORDS = ["dump", "archive", "table", "nightly"]
const HERE = "skills/i122-database"
type Found = { kind: string; confident: boolean; section?: { path: string; text: string }; paths: { path: string }[]; hint?: string }

for (const h of harnesses) it.skipIf(!h.available())(`I122 [${h.platform}]: masp_tool_find's keywords reach MainSpace and find the section the sentence alone does not`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  try {
    const file = join(rig.projectA, ".agents", "skills", "i122-database", "SKILL.md")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, SKILL)
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I122 keywords", rig.projectA)
    await waitFor(async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id), 20_000, "the session registered")
    await rig.prompt(s, "look after the database")
    await waitFor(async () => ((await asOwner(server.baseUrl, "/v1/skills")).body.skills as { name: string }[]).some((k) => k.name === "i122-database"), 30_000, "the skill catalogued")

    // The sentence with the caller's keywords: the section they name, as text, in the one call.
    const withKeywords = await rig.callTool(s, "masp_tool_find", { path: "skills", query: QUESTION, keywords: KEYWORDS }) as Found
    expect(withKeywords).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i122-database/taking-a-copy", text: expect.stringContaining("Dump every table into an archive") } })
    expect(withKeywords.hint).toBeUndefined()

    // The same sentence alone: the sections that hold one of its words, none of them sure, no text, and the line that
    // asks for keywords. The section it was after is not among them. (Asked inside the skill, because a host may bring
    // skills of its own, as Codex does, and their sections hold such words too.)
    const alone = await rig.callTool(s, "masp_tool_find", { path: HERE, query: QUESTION }) as Found
    expect(alone).toMatchObject({ kind: "search", confident: false })
    expect(alone.section).toBeUndefined()
    expect(alone.paths.map((p) => p.path).sort()).toEqual(["skills/i122-database/planning", "skills/i122-database/retrying"])
    expect(alone.hint).toContain("search again with `keywords`")

    // A session whose tool list is older has no such input: it gets the same paths and is not asked for what it cannot send.
    const older = (await post(server.baseUrl, { ...registerBody({ platform: h.platform, host_session_id: "i122-older-session", handle: "@older-i122" }), directory: rig.projectA, host_created_at: Date.now(), host_updated_at: Date.now(), tools_contract: 3 })).json.agent_id as string
    const fromOlder = (await find({ base: server.baseUrl, agent: older, platform: h.platform }, { path: HERE, query: QUESTION })).body as Found
    expect(fromOlder).toMatchObject({ kind: "search", confident: false })
    expect(fromOlder.paths.map((p) => p.path).sort()).toEqual(["skills/i122-database/planning", "skills/i122-database/retrying"])
    expect(fromOlder.hint).not.toContain("keywords")
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
