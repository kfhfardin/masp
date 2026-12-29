import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { attemptOf, skillFile } from "../helpers/library.js"

// LLD 17 §7.5, §7.6 and §7.8 on every host (I103, approved by the owner on 2026-12-24; upgraded for §7.8 on 2026-12-28):
// skills are consulted at the action, and nobody is blocked for good. The skill is an ordinary SKILL.md folder in the
// project. Its sections say which commands they are for. A session whose tools take `report` is served the whole skill
// at the first action one of its sections is for, once in a context, without MASP's markers; a section marked
// `required` holds that call back once with the skill as the reason, and the second attempt runs. A context that holds
// the skill whole gets nothing more for any of its sections.
const SKILL = skillFile("i103-release", [
  "# Releasing", "How this project is released.", "",
  "## Before you tag", '<!-- masp: when.commands ["git tag v*"] -->', "Check that the changelog names the version.", "",
  "## Publishing", '<!-- masp: when.commands ["npm publish*"]; required -->', "Run the dry run first, then publish with provenance.", "",
  "## Taking a release back", '<!-- masp: when.commands ["npm unpublish*"]; required -->', "Deprecate instead of unpublishing whenever a day has passed.", "",
  "## Version numbers", '<!-- masp: when.commands ["npm version*"]; inject -->', "Patch for fixes, minor for features, never major without the owner.",
].join("\n"))
const WHOLE = "[MASP skill] skills/i103-release applies to this action, whole:"

for (const h of harnesses) it.skipIf(!h.available())(`I103 [${h.platform}]: a skill is served whole at the action it is for, once a context; a required section holds the call back once`, async () => {
  const rig: Rig = await h.open()
  const attempt = attemptOf(rig)
  const server = await startServer()
  try {
    const file = join(rig.projectA, ".agents", "skills", "i103-release", "SKILL.md")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, SKILL)
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I103 skills", rig.projectA)
    await waitFor(async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id), 20_000, "the session registered")
    await rig.prompt(s, "start the release work")
    type Listed = { name: string; state: string; hinted: number; read: number; required_blocks: number; misses: number }
    const skill = async () => ((await asOwner(server.baseUrl, "/v1/skills")).body.skills as Listed[]).find((k) => k.name === "i103-release")
    // A skill needs nobody: it is current as soon as the session's start catalogued it.
    await waitFor(async () => Boolean(await skill()), 30_000, "the skill catalogued")

    // A required section, first in its context: the call is refused once with the whole skill as the reason; then it runs.
    const held = await attempt(s, "command", "npm publish --provenance")
    expect(held.held).toBe(true)
    expect(held.given).toContain(WHOLE)
    for (const text of ["Check that the changelog names the version.", "Run the dry run first, then publish with provenance.", "Deprecate instead of unpublishing", "Patch for fixes"]) expect(held.given).toContain(text)
    expect(held.given).not.toContain("<!-- masp")
    expect(await attempt(s, "command", "npm publish --provenance")).toEqual({ held: false, given: "" })

    // The context holds the skill whole: no section of it is pointed to, held back for or injected again.
    expect(await attempt(s, "command", "git tag v1.0.0")).toEqual({ held: false, given: "" })
    expect(await attempt(s, "command", "npm unpublish pkg@1.0.0")).toEqual({ held: false, given: "" })
    expect(await attempt(s, "command", "npm version patch")).toEqual({ held: false, given: "" })
    expect(await attempt(s, "command", "git status")).toEqual({ held: false, given: "" })

    // What the owner sees: one call held back, and the skill read once.
    await waitFor(async () => (await skill())?.read === 1, 20_000, "the read counted")
    expect(await skill()).toMatchObject({ state: "active", required_blocks: 1, misses: 0, read: 1 })

    // After a compaction the context holds none of it: the next action it is for serves it whole again, once.
    await rig.compact(s)
    await rig.prompt(s, "tag the next one")
    const again = await attempt(s, "command", "git tag v1.1.0")
    expect(again).toMatchObject({ held: false, given: expect.stringContaining(WHOLE) })
    expect(await attempt(s, "command", "git tag v1.1.1")).toEqual({ held: false, given: "" })
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
