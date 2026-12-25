import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { freePort, get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §4.4 on every host (I115, approved by the owner on 2026-12-24): the check before every action is complete,
// fresh and silent when nothing applies (D8). Every tool call of a session is checked and MainSpace's count agrees with
// the calls made; a rule that comes into force during the session reaches the next matching action; a skill that
// declares no keys is still pointed to, through the keys MainSpace derived, until its pointers keep going unread; and
// when MainSpace cannot be reached the action runs and the check that could not run is counted.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const LINT = "[MASP rule] rules/build/lint-first: Lint before you build."
const DB = '[MASP skill] skills/i115-db/migrating applies to this action. Read it first: masp_tool_find {path: "skills/i115-db/migrating"}'

for (const h of harnesses) it.skipIf(!h.available())(`I115 [${h.platform}]: every tool call is checked, freshly and silently, and the counts agree`, async () => {
  const rig: Rig = await h.open()
  const dataDir = mkdtempSync(join(tmpdir(), "masp-i115-")), port = await freePort()
  // Three unread pointers in a row switch a derived key off here (twenty by default).
  const start = () => startServer({ dataDir, port, env: { MASP_DERIVED_UNREAD: "3" } })
  let server = await start()
  try {
    const p = rig.projectA
    write(p, ".agents/rules/build/lint-first.md", ruleFile("Lint first", 'when:\n  commands: ["npm run build*"]', "Lint before you build."))
    // A skill as most are written: no `masp` block, and a shell block that shows the command it is about.
    write(p, ".agents/skills/i115-db/SKILL.md", skillFile("i115-db", "# Database\nHow the schema changes.\n\n## Migrating\nTake a backup, then:\n\n```sh\ndbtool migrate --all\n```\n"))
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I115 check", p)
    const agentOf = async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    await waitFor(async () => Boolean(await agentOf()), 20_000, "the session registered")
    const agent = (await agentOf())!.agent_id
    await rig.prompt(s, "start")
    type Rule = { id: string; path: string; proposal: unknown; confirmed_revision: string | null }
    const rules = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as Rule[]
    const confirm = async (path: string) => {
      await waitFor(async () => Boolean((await rules()).find((r) => r.path === path)?.proposal), 30_000, `the rule file ${path} catalogued`)
      expect((await asOwner(server.baseUrl, `/v1/rules/${(await rules()).find((r) => r.path === path)!.id}/confirm`, {})).status).toBe(200)
    }
    const checks = async () => ((await asOwner(server.baseUrl, "/v1/rules/checks")).body.agents as { agent_id: string; run: number; found: number; late: number; skipped: number }[]).find((a) => a.agent_id === agent) ?? { run: 0, found: 0, late: 0, skipped: 0 }
    const newContext = async (words: string) => { await rig.compact(s); await rig.prompt(s, words) }
    await confirm("build/lint-first")
    await newContext("build it")

    // Five tool calls: two have something that applies, three have nothing and get nothing.
    expect(await rig.toolAttempt(s, "command", "npm run build")).toEqual({ held: false, given: LINT })
    expect(await rig.toolAttempt(s, "command", "ls -la")).toEqual({ held: false, given: "" })
    expect(await rig.toolAttempt(s, "read", "package.json")).toEqual({ held: false, given: "" })
    expect(await rig.toolAttempt(s, "command", "git status")).toEqual({ held: false, given: "" })
    // The skill declares no keys: the command in its shell block is the key MainSpace derived, and it points.
    expect(await rig.toolAttempt(s, "command", "dbtool migrate --all")).toEqual({ held: false, given: DB })
    await rig.finishTurn(s)
    await waitFor(async () => (await checks()).run === 5, 30_000, "the five checks counted")
    expect(await checks()).toMatchObject({ run: 5, found: 2, late: 0, skipped: 0 })

    // A rule written during the session: held back as a rule file is, written, confirmed by the owner, and then in the
    // keys within five seconds, with no new session and no compaction.
    const force = ruleFile("No force push", 'when:\n  commands: ["git push --force*"]', "Never force-push a shared branch.")
    expect((await rig.toolAttempt(s, "edit", ".agents/rules/build/no-force.md", force)).held).toBe(true)
    expect((await rig.toolAttempt(s, "edit", ".agents/rules/build/no-force.md", force)).held).toBe(false)
    await confirm("build/no-force")
    await new Promise((r) => setTimeout(r, 5_500))
    expect(await rig.toolAttempt(s, "command", "git push --force origin main")).toEqual({ held: false, given: "[MASP rule] rules/build/no-force: Never force-push a shared branch." })

    // The derived key's pointer went unread once above. Twice more, each in a new context, and it is switched off: the
    // next context gets no pointer, and the owner sees which key was switched off.
    for (const words of ["migrate again", "and again"]) {
      await newContext(words)
      expect((await rig.toolAttempt(s, "command", "dbtool migrate --all")).given).toBe(DB)
    }
    await newContext("migrate once more")
    expect(await rig.toolAttempt(s, "command", "dbtool migrate --all")).toEqual({ held: false, given: "" })
    const skills = (await asOwner(server.baseUrl, "/v1/skills")).body.skills as { name: string; switched_off: string[] }[]
    expect(skills.find((k) => k.name === "i115-db")).toMatchObject({ switched_off: ["skills/i115-db/migrating"] })

    // MainSpace cannot be reached: the action runs, nothing is added, and the check that could not run is counted.
    await rig.finishTurn(s)
    await server.stop()
    expect(await rig.toolAttempt(s, "command", "npm run build")).toEqual({ held: false, given: "" })
    server = await start()
    expect(await rig.toolAttempt(s, "command", "ls")).toEqual({ held: false, given: "" })
    await rig.finishTurn(s)
    await waitFor(async () => (await checks()).skipped >= 1, 30_000, "the skipped check counted")

    // A host whose check before a call must be approved by its user first: until then the check runs right after the
    // call, so the rule arrives in time for the next one, nothing is held back, and the owner sees it ran late.
    if (rig.withoutCheckBefore) {
      await newContext("build it again")
      await rig.withoutCheckBefore(async () => { expect(await rig.toolAttempt(s, "command", "npm run build")).toEqual({ held: false, given: LINT }) })
      await rig.finishTurn(s)
      await waitFor(async () => (await checks()).late >= 1, 30_000, "the late check counted")
    } else expect((await checks()).late).toBe(0)
  } finally {
    await rig.close()
    await server.stop()
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}, 900_000)
