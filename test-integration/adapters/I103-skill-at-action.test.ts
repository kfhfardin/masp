import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { skillFile } from "../helpers/library.js"

// LLD 17 §7.5 and §7.6 on every host (I103, approved by the owner on 2026-12-24): skills are consulted at the action,
// and nobody is blocked for good. The skill is an ordinary SKILL.md folder in the project. Its sections say which
// commands they are for; MASP points the model to the one that applies when the command comes up, once in a context,
// holds a call back once for a section marked `required`, and lets the second attempt run whether it was read or not.
const SKILL = skillFile("i103-release", [
  "# Releasing", "How this project is released.", "",
  "## Before you tag", '<!-- masp: when.commands ["git tag v*"] -->', "Check that the changelog names the version.", "",
  "## Publishing", '<!-- masp: when.commands ["npm publish*"]; required -->', "Run the dry run first, then publish with provenance.", "",
  "## Taking a release back", '<!-- masp: when.commands ["npm unpublish*"]; required -->', "Deprecate instead of unpublishing whenever a day has passed.", "",
  "## Version numbers", '<!-- masp: when.commands ["npm version*"]; inject -->', "Patch for fixes, minor for features, never major without the owner.",
].join("\n"))
const pointer = (path: string) => `[MASP skill] ${path} applies to this action. Read it first: masp_tool_find {path: "${path}"}`

for (const h of harnesses) it.skipIf(!h.available())(`I103 [${h.platform}]: a skill section is pointed to at the action, once; a required one holds the call back once`, async () => {
  const rig: Rig = await h.open()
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

    // The command a section is for: one line at the tail, once in this context. Another command: nothing.
    expect(await rig.toolAttempt(s, "command", "git tag v1.0.0")).toEqual({ held: false, given: pointer("skills/i103-release/before-you-tag") })
    expect(await rig.toolAttempt(s, "command", "git tag v1.0.1")).toEqual({ held: false, given: "" })
    expect(await rig.toolAttempt(s, "command", "git status")).toEqual({ held: false, given: "" })

    // A required section: the first call is refused with the pointer as the reason. Read, and the call runs.
    expect(await rig.toolAttempt(s, "command", "npm publish --provenance")).toEqual({ held: true, given: pointer("skills/i103-release/publishing") })
    const section = await rig.callTool(s, "masp_tool_find", { path: "skills/i103-release/publishing" }) as { kind: string; section: { text: string } }
    expect(section).toMatchObject({ kind: "section", section: { text: expect.stringContaining("Run the dry run first") } })
    expect(await rig.toolAttempt(s, "command", "npm publish --provenance")).toEqual({ held: false, given: "" })

    // Another required section, not read: the second attempt runs all the same, and the miss is counted for the owner.
    expect(await rig.toolAttempt(s, "command", "npm unpublish pkg@1.0.0")).toEqual({ held: true, given: pointer("skills/i103-release/taking-a-release-back") })
    expect(await rig.toolAttempt(s, "command", "npm unpublish pkg@1.0.0")).toEqual({ held: false, given: "" })
    expect(await rig.toolAttempt(s, "command", "npm unpublish pkg@1.0.0")).toEqual({ held: false, given: "" })

    // `inject`: the section's own text instead of a pointer, so the model needs no call at all.
    const injected = await rig.toolAttempt(s, "command", "npm version patch")
    expect(injected.held).toBe(false)
    expect(injected.given).toContain("[MASP skill] skills/i103-release/version-numbers:")
    expect(injected.given).toContain("Patch for fixes, minor for features, never major without the owner.")
    expect((await rig.toolAttempt(s, "command", "npm version minor")).given).toBe("")

    // What the owner sees: two calls held back, one of them acted on unread; one section read through the tool and one by injection.
    await waitFor(async () => (await skill())?.misses === 1, 20_000, "the miss counted")
    expect(await skill()).toMatchObject({ state: "active", required_blocks: 2, misses: 1, read: 2 })

    // After a compaction the context holds none of it: the pointer comes again.
    await rig.compact(s)
    await rig.prompt(s, "tag the next one")
    expect(await rig.toolAttempt(s, "command", "git tag v1.1.0")).toEqual({ held: false, given: pointer("skills/i103-release/before-you-tag") })
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
