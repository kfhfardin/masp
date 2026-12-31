import { execFile } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterAll, beforeAll, expect, it } from "vitest"
import { startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { find, keys, ruleFile, skillFile, upload, type Entry, type Who } from "../helpers/library.js"

// LLD 17 §9.4, §6.2 and §9.2 on the real server and the real CLI (I117, approved by the owner on 2026-12-24): the owner's
// commands for the registry of rules and skills, and the one an Agent runs to carry out its user's yes. The hooks tell an
// agent to run `masp rule confirm <rule>` and `masp skill confirm <skill>`; these are those commands.
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
let server: RunningServer
let claude: Who, other: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i117"
const cli = async (...args: string[]) => {
  try { return { code: 0, out: (await promisify(execFile)(process.execPath, [CLI, ...args, "--server", base()], { env: { ...process.env, MASP_DATA_DIR: server.dataDir, MASP_SERVER: base() }, encoding: "utf8", timeout: 60_000 })).stdout } }
  catch (e) { const err = e as { code: number; stdout: string; stderr: string }; return { code: err.code, out: err.stdout + err.stderr } }
}
const rule = (key: string, when: string, text: string, scope: "space" | "all" = "space"): Entry => ({ kind: "rule", scope, key, text: ruleFile(key.split("/").pop()!.replace(/-/g, " "), when, text) })
const NPM = "In this project install every dependency with npm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const PNPM = NPM.replace("with npm", "with pnpm")
const release = (required: boolean, more = "") => ({ kind: "skill" as const, scope: "space" as const, key: "i117-release", text: skillFile("i117-release", `# Releasing\nHow this project is released.\n\n## Publishing\n<!-- masp: when.commands ["npm publish*"]${required ? "; required" : ""} -->\nRun the dry run first.${more}`, "  path: release/i117\n"), sources: [`${SPACE}/.claude/skills/i117-release`] })

beforeAll(async () => {
  server = await startServer()
  claude = { base: base(), platform: "claude-code", agent: await registerAgent(base(), "claude-code", "i117-claude", SPACE) }
  other = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i117-other", "C:/src/i117-other") }
}, 60_000)
afterAll(async () => { await server?.stop() })

it("I117: `masp rule` lists, shows every waiting proposal with its exact text for one answer, and confirms on the owner's word or a carried yes", async () => {
  expect((await upload(claude, [rule("release/owner-authorizes", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's separate authorization."), rule("secrets/never-in-messages", "when: always", "Never put a credential in a message.", "all")])).status).toBe(200)
  const listed = await cli("rule", "list")
  expect(listed.code).toBe(0)
  expect(listed.out).toMatch(/rules\/release\/owner-authorizes\s+proposed\s+space c:\/src\/i117/)
  expect(listed.out).toMatch(/rules\/secrets\/never-in-messages\s+proposed\s+all/)
  expect(listed.out).toContain("2 proposals wait for you: masp rule confirm")

  // With nobody to answer, every proposal is shown with its exact text and nothing is confirmed.
  const shown = await cli("rule", "confirm")
  expect(shown.code).toBe(3)
  expect(shown.out).toContain("new rule rules/release/owner-authorizes  (space c:/src/i117)  owner authorizes")
  expect(shown.out).toContain("  | Every release needs the owner's separate authorization.")
  expect(shown.out).toContain("  | Never put a credential in a message.")
  expect(shown.out).toContain(`found by ${claude.agent}`)
  expect(shown.out).toContain("2 proposals still wait: nothing was confirmed")
  expect((await keys(claude)).rules).toEqual([])

  // One answer puts them all in force.
  const all = await cli("rule", "confirm", "--yes")
  expect(all).toMatchObject({ code: 0 })
  expect(all.out).toContain("in force: rules/release/owner-authorizes")
  expect(all.out).toContain("in force: rules/secrets/never-in-messages")
  expect((await keys(claude)).rules.map((r) => r.path).sort()).toEqual(["rules/release/owner-authorizes", "rules/secrets/never-in-messages"])
  expect((await cli("rule", "confirm")).out).toContain("no proposal waits")

  // A changed file is a proposal again. The Agent that asked its user carries the yes for that one rule, and is named.
  expect((await upload(claude, [rule("release/owner-authorizes", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's authorization, in writing.")])).status).toBe(200)
  expect((await cli("rule", "show", "rules/release/owner-authorizes")).out).toContain("change to rules/release/owner-authorizes")
  const carried = await cli("rule", "confirm", "rules/release/owner-authorizes", "--carried-by", claude.agent)
  expect(carried).toEqual({ code: 0, out: `in force: rules/release/owner-authorizes (the user's yes, carried by ${claude.agent})\n` })
  const events = (await asOwner(base(), "/v1/events?type=rule.confirmed&limit=20")).body.events as { payload: { carried_by: string | null; path: string } }[]
  expect(events.at(-1)!.payload).toMatchObject({ path: "release/owner-authorizes", carried_by: claude.agent })
  expect((await find(claude, { path: "rules/release/owner-authorizes" })).body.rule.text).toContain("in writing")

  // The owner's own rule, from a file; block, let back, retire.
  const file = join(server.dataDir, "no-force.md")
  writeFileSync(file, ruleFile("No force push", 'when:\n  commands: ["git push --force*"]', "Never force-push a shared branch."))
  expect(await cli("rule", "add", "git/no-force-push", "--file", file)).toEqual({ code: 0, out: "rules/git/no-force-push is in force (all)\n" })
  expect((await keys(other)).rules.map((r) => r.path)).toContain("rules/git/no-force-push")
  expect((await cli("rule", "block", "git/no-force-push")).out).toContain("blocked: no agent gets it")
  expect((await keys(other)).rules.map((r) => r.path)).not.toContain("rules/git/no-force-push")
  expect((await cli("rule", "unblock", "rules/git/no-force-push")).out).toContain("in force again")
  expect((await cli("rule", "retire", "git/no-force-push")).out).toContain("retired for good")
  expect((await cli("rule", "list")).out).toMatch(/rules\/git\/no-force-push\s+retired/)

  // A place two spaces have needs its space; what does not exist says so; a wrong call is a usage error.
  expect((await upload(other, [rule("release/owner-authorizes", "when: always", "Another project's own rule.")])).status).toBe(200)
  const twice = await cli("rule", "show", "rules/release/owner-authorizes")
  expect(twice).toMatchObject({ code: 1 })
  expect(twice.out).toContain("is in more than one space; name one with --space <directory>")
  expect((await cli("rule", "show", "rules/release/owner-authorizes", "--space", "C:/src/i117-other")).out).toContain("proposed, in force for nobody")
  expect(await cli("rule", "block", "rules/none")).toMatchObject({ code: 1, out: expect.stringContaining("nothing at rules/none") })
  expect((await cli("rule", "frobnicate", "x")).code).toBe(2)
  // No command shows a credential.
  const key = readFileSync(join(server.dataDir, "owner.key"), "utf8").trim()
  for (const out of [listed.out, shown.out, all.out, carried.out]) expect(out).not.toContain(key)
}, 120_000)

it("I117: `masp skill` shows revisions and copies, carries a permission for a change that loosens, reverts, blocks and retires", async () => {
  expect((await upload(claude, [release(true)])).body.results).toMatchObject([{ outcome: "current" }])
  expect((await upload(claude, [release(false)])).body.results).toMatchObject([{ outcome: "failed" }])
  const listed = await cli("skill", "list")
  expect(listed.out).toMatch(/skills\/release\/i117\s+active\s+space c:\/src\/i117\s+r2/)
  expect(listed.out).toContain("(a change waits for a permission)")
  const shown = await cli("skill", "show", "i117-release")
  expect(shown.out).toContain("skills/release/i117  active  (space c:/src/i117)  About i117-release.")
  expect(shown.out).toMatch(/srv_\S+\s+current/)
  expect(shown.out).toMatch(/srv_\S+\s+failed\s+.*it drops the required mark of "publishing"/)
  expect(shown.out).toContain(`copy on claude-code: ${SPACE}/.claude/skills/i117-release`)

  // The Agent carries its user's permission: the change that was held back is current, as it was written.
  expect(await cli("skill", "confirm", "skills/release/i117", "--carried-by", claude.agent)).toEqual({ code: 0, out: `skills/release/i117: the change is current (the user's permission, carried by ${claude.agent})\n` })
  expect((await keys(claude)).sections.find((s) => s.path === "skills/release/i117/publishing")).toMatchObject({ required: false })
  expect(await cli("skill", "confirm", "i117-release")).toMatchObject({ code: 1, out: expect.stringContaining("no change of this skill waits") })

  // The owner goes back to the first revision; blocks, lets back, retires.
  const first = /(srv_\S+)\s+superseded/.exec((await cli("skill", "show", "i117-release")).out)![1]!
  expect((await cli("skill", "revert", "i117-release", first)).out).toContain(`reverted to ${first}`)
  expect((await keys(claude)).sections.find((s) => s.path === "skills/release/i117/publishing")).toMatchObject({ required: true })
  expect((await cli("skill", "block", "i117-release")).out).toContain("blocked: no agent is pointed to it")
  expect((await find(claude, { path: "skills/release/i117" })).status).toBe(404)
  expect((await cli("skill", "unblock", "i117-release")).out).toContain("in force again")
  expect((await cli("skill", "retire", "i117-release")).out).toContain("retired for good")
  expect((await cli("skill", "list")).out).toMatch(/skills\/release\/i117\s+retired/)
  expect((await cli("skill", "revert", "i117-release")).code).toBe(2)
}, 120_000)

it("I117: `masp conflict` lists a marked pair and takes the owner's answer as a settlement", async () => {
  expect((await upload(claude, [rule("tools/use-npm", 'when:\n  commands: ["* install*"]', NPM), rule("tools/use-pnpm", 'when:\n  commands: ["* install*"]', PNPM)])).status).toBe(200)
  expect((await cli("rule", "confirm", "tools/use-npm")).code).toBe(0)
  expect((await cli("rule", "confirm", "tools/use-pnpm")).code).toBe(0)
  const listed = await cli("conflict", "list")
  const id = /^(cfl_\S+)\s+open\s+rules\/tools\/use-n?p?n?pm\s+and\s+rules\/tools\/use-p?n?pm/m.exec(listed.out)?.[1]
  expect(id).toBeDefined()
  expect((await cli("conflict", "settle", id!)).code).toBe(2)
  expect((await cli("conflict", "settle", id!, "--text", "Use pnpm.", "--holds", "rules/other")).code).toBe(1)
  const settled = await cli("conflict", "settle", id!, "--text", "Use pnpm in this project.", "--holds", "rules/tools/use-pnpm")
  expect(settled.code).toBe(0)
  expect(settled.out).toMatch(/^settled by rules\/settled\/\S+, in force now; rules\/tools\/use-pnpm holds\n$/)
  expect((await cli("conflict", "list")).out).toMatch(new RegExp(`${id}\\s+settled\\s+.*settled by rules/settled/`))
  expect((await keys(claude)).rules.find((r) => r.path.startsWith("rules/settled/"))).toBeDefined()
  expect((await cli("conflict", "list", "--json")).out).toContain('"state":"settled"')
}, 120_000)
