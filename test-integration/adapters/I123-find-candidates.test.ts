import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { skillFile } from "../helpers/library.js"

// LLD 17 §8.3 on every host (I123, approved by the owner on 2026-12-25): when MASP is not sure which section a search
// is after, the caller chooses. It gets up to ten candidates in MASP's order, each with a small context: the one sentence
// its author wrote about it, or the words most its own; and one line that says to read the one that fits. The same
// candidates and lines reach the model through OpenCode's own tool and through the relays of Claude Code and Codex.
const ABOUT = "How a build is put on the staging servers before a release."
const DEPLOY = skillFile("i123-deploy", [
  "# Deploying", "How this project's builds are deployed.", "",
  "## Staging", `<!-- masp: about "${ABOUT}" -->`, "Push the build with the deploy script to staging and watch the health page.", "",
  "## Production", "Push the build with the deploy script to production once staging is green and the window is open.", "",
  "## Rollback", "Push the previous build with the deploy script when the health page turns red.", "",
  "## Keys", "Keep the signing keys in the vault and rotate them every quarter.",
].join("\n"))
// Twelve sections that one search matches alike: it gives ten.
const MANY = skillFile("i123-many", ["# Migrations", "The steps of a migration.", "", ...Array.from({ length: 12 }, (_, i) => [`## Step ${i + 1}`, `Run migration step ${i + 1} and then check the migration log.`, ""]).flat()].join("\n"))
const CHOOSE = "Candidates, best first, each with a line about it. Read the one that fits: masp_tool_find {path}."
type Found = { kind: string; confident: boolean; section?: { path: string; text: string }; paths: { path: string; line: string }[]; hint?: string }

for (const h of harnesses) it.skipIf(!h.available())(`I123 [${h.platform}]: a search that is not sure gives the candidates with their lines, and the caller reads the one it chooses`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  try {
    for (const [name, text] of [["i123-deploy", DEPLOY], ["i123-many", MANY]] as const) {
      const file = join(rig.projectA, ".agents", "skills", name, "SKILL.md")
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I123 candidates", rig.projectA)
    await waitFor(async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id), 20_000, "the session registered")
    await rig.prompt(s, "deploy the build")
    const catalogued = async () => ((await asOwner(server.baseUrl, "/v1/skills")).body.skills as { name: string }[]).map((k) => k.name)
    await waitFor(async () => { const all = await catalogued(); return all.includes("i123-deploy") && all.includes("i123-many") }, 30_000, "both skills catalogued")

    // Three sections hold the sentence's words alike: no text, the candidates in MASP's order with their lines, the line
    // that says to choose. The section whose author wrote a sentence shows that sentence; the others their own words.
    const unsure = await rig.callTool(s, "masp_tool_find", { path: "skills/i123-deploy", query: "push the build with the deploy script", keywords: ["push", "build", "deploy", "script"] }) as Found
    expect(unsure).toMatchObject({ kind: "search", confident: false, hint: CHOOSE })
    expect(unsure.section).toBeUndefined()
    expect(unsure.paths).toEqual([
      { path: "skills/i123-deploy/rollback", line: "rollback, previous, turns, red, health, page, push, build" },
      { path: "skills/i123-deploy/production", line: "production, once, green, window, open, staging, push, build" },
      { path: "skills/i123-deploy/staging", line: ABOUT },
      { path: "skills/i123-deploy", line: "deploying, project, builds, deployed" },
      { path: "skills/i123-deploy/keys", line: "keys, keep, signing, vault, rotate, every, quarter" },
    ])

    // The caller chooses one by its line and reads it: its text.
    const chosen = await rig.callTool(s, "masp_tool_find", { path: "skills/i123-deploy/staging" }) as { kind: string; section: { path: string; text: string } }
    expect(chosen).toMatchObject({ kind: "section", section: { path: "skills/i123-deploy/staging", text: expect.stringContaining("Push the build with the deploy script to staging") } })

    // More than ten sections match: ten candidates.
    const many = await rig.callTool(s, "masp_tool_find", { path: "skills/i123-many", query: "run the migration and check the log", keywords: ["migration", "step", "log"] }) as Found
    expect(many).toMatchObject({ kind: "search", confident: false, hint: CHOOSE })
    expect(many.paths).toHaveLength(10)
    expect(new Set(many.paths.map((p) => p.path)).size).toBe(10)
    for (const p of many.paths) expect(p.path).toMatch(/^skills\/i123-many\/step-\d+$/)
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
