import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { find, keys, keysIfChanged, manifest, ruleFile, skillFile, texts, upload, uploadRaw, type Who } from "../helpers/library.js"

// LLD 17 §6.2, §9.3 to §9.5 on the real server (I104, approved by the owner on 2026-12-24): a rule file is a proposal
// until the owner confirms it; the owner's block and retire take an entry out of delivery and finding while every
// revision and its author are kept; a file that does not validate is refused with its reason; a write is one revision,
// all of it or none of it, and a read never waits for one or sees half of it (D15).
let server: RunningServer
let claude: Who, codex: Who, elsewhere: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i104"

beforeAll(async () => {
  server = await startServer()
  claude = { base: base(), platform: "claude-code", agent: await registerAgent(base(), "claude-code", "i104-claude", SPACE) }
  codex = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i104-codex", SPACE) }
  elsewhere = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i104-elsewhere", "C:/src/other") }
}, 60_000)
afterAll(async () => { await server?.stop() })

const ownerRules = async () => (await asOwner(base(), "/v1/rules")).body.rules as { id: string; path: string; state: string; confirmed_revision: string | null; proposal: { text: string; author_agent: string } | null }[]
const ownerSkills = async () => (await asOwner(base(), "/v1/skills")).body.skills as { id: string; name: string; state: string; revisions: number }[]
const revisions = async (id: string) => (await asOwner(base(), `/v1/skills/${id}`)).body.revisions as { id: string; state: string; author_agent: string | null; regression: string | null }[]

it("I104: a rule file binds nobody until the owner confirms it, and block and retire take it out of delivery and finding", async () => {
  const rule = { kind: "rule" as const, scope: "space" as const, key: "release/owner-authorizes", text: ruleFile("The owner authorizes every release", 'when:\n  commands: ["npm publish*"]\n  tasks: [release]', "Every release needs the owner's separate authorization.") }
  expect((await manifest(claude, [rule])).body.wanted).toHaveLength(1)
  expect((await upload(claude, [rule])).body.results).toEqual([{ kind: "rule", scope: "space", key: "release/owner-authorizes", outcome: "proposed" }])

  // A proposal: shown to the owner with its text and its author, in force for nobody.
  expect((await keys(claude)).rules).toEqual([])
  const listed = (await ownerRules()).find((r) => r.path === "release/owner-authorizes")!
  expect(listed).toMatchObject({ state: "active", confirmed_revision: null, proposal: { text: "Every release needs the owner's separate authorization.", author_agent: claude.agent } })

  // No Agent puts a rule in force, and none reads the owner's list or its controls.
  const asAgent = await fetch(`${base()}/v1/rules/${listed.id}/confirm`, { method: "POST", headers: authHeaders(base(), claude.agent, "claude-code"), body: "{}" })
  expect(asAgent.status).toBe(403)
  expect((await fetch(`${base()}/v1/conflicts`, { headers: authHeaders(base(), claude.agent, "claude-code") })).status).toBe(403)
  expect((await keys(claude)).rules).toEqual([])

  // The owner's word puts it in force, for that space's Agents on every host and for no other space.
  expect((await asOwner(base(), `/v1/rules/${listed.id}/confirm`, {})).status).toBe(200)
  const table = await keys(codex)
  expect(table.rules.map((r) => r.path)).toEqual(["rules/release/owner-authorizes"])
  expect(JSON.stringify(table)).not.toContain("separate authorization")
  expect((await keys(elsewhere)).rules).toEqual([])
  expect((await keysIfChanged(codex, table.version)).status).toBe(304)
  expect((await texts(codex, { rules: ["rules/release/owner-authorizes"] })).body.texts).toEqual({ "rules/release/owner-authorizes": "Every release needs the owner's separate authorization." })
  expect((await texts(elsewhere, { rules: ["rules/release/owner-authorizes"] })).body.texts).toEqual({})
  // The text was just delivered to this context, so its task names the rule by its path (§8.1).
  expect((await find(codex, { path: "rules", task: "release" })).body).toMatchObject({ kind: "task", rules: [], rule_paths: ["rules/release/owner-authorizes"] })

  // Blocked: no key, no text, not found. Let back: as before, and the table's stamp says it changed.
  expect((await asOwner(base(), `/v1/rules/${listed.id}/block`, {})).body).toMatchObject({ state: "blocked" })
  expect((await keys(codex)).rules).toEqual([])
  expect((await keysIfChanged(codex, table.version)).status).toBe(200)
  expect((await texts(codex, { rules: ["rules/release/owner-authorizes"] })).body.texts).toEqual({})
  expect((await find(codex, { path: "rules/release/owner-authorizes" })).status).toBe(404)
  expect((await asOwner(base(), `/v1/rules/${listed.id}/unblock`, {})).body).toMatchObject({ state: "active" })
  expect((await keys(codex)).rules).toHaveLength(1)

  // Retired: for good. The rule and its revision are kept, and its file changes nothing any more.
  expect((await asOwner(base(), `/v1/rules/${listed.id}/retire`, {})).body).toMatchObject({ state: "retired" })
  expect((await keys(codex)).rules).toEqual([])
  expect((await ownerRules()).find((r) => r.id === listed.id)).toMatchObject({ state: "retired", confirmed_revision: expect.stringMatching(/^rrv_/) })
  expect((await upload(claude, [{ ...rule, text: rule.text + "Again.\n" }])).body.results).toMatchObject([{ outcome: "refused", reason: expect.stringContaining("retired") }])
  expect((await asOwner(base(), `/v1/rules/${listed.id}/unblock`, {})).status).toBe(409)
  expect((await asOwner(base(), "/v1/rules/rul_none/block", {})).status).toBe(404)
})

it("I104: a skill needs nobody, and the owner's block takes it out of the keys, the tree and search", async () => {
  const skill = { kind: "skill" as const, scope: "space" as const, key: "i104-deploy", text: skillFile("i104-deploy", '# Deploy\nHow this space deploys.\n\n## Rolling out\n<!-- masp: when.commands ["kubectl rollout*"] -->\nRoll out one zone at a time.', "  path: ops/i104-deploy\n") }
  expect((await upload(claude, [skill])).body.results).toMatchObject([{ outcome: "current" }])
  const id = (await ownerSkills()).find((s) => s.name === "i104-deploy")!.id
  expect((await keys(codex)).sections.map((s) => s.path)).toContain("skills/ops/i104-deploy/rolling-out")
  expect((await find(codex, { path: "skills/ops/i104-deploy/rolling-out" })).body).toMatchObject({ kind: "section", section: { text: expect.stringContaining("one zone at a time") } })
  expect((await find(codex, { path: "skills", query: "roll out one zone" })).body).toMatchObject({ kind: "search", confident: true })
  expect((await find(codex, {})).body.children).toEqual(expect.arrayContaining([expect.objectContaining({ path: "skills", kind: "skills" }), expect.objectContaining({ path: "rules", kind: "rules" })]))

  expect((await asOwner(base(), `/v1/skills/${id}/block`, {})).body).toMatchObject({ state: "blocked" })
  expect((await keys(codex)).sections.filter((s) => s.path.startsWith("skills/ops/i104-deploy"))).toEqual([])
  expect((await find(codex, { path: "skills/ops/i104-deploy/rolling-out" })).status).toBe(404)
  expect((await find(codex, { path: "skills", query: "roll out one zone" })).body).toMatchObject({ kind: "search", confident: false, paths: [] })
  expect((await revisions(id))).toMatchObject([{ state: "current", author_agent: claude.agent }])
  expect((await asOwner(base(), `/v1/skills/${id}/unblock`, {})).body).toMatchObject({ state: "active" })
  expect((await find(codex, { path: "skills/ops/i104-deploy/rolling-out" })).status).toBe(200)
})

it("I104: a file that does not validate is refused with its reason, and nothing of it is stored", async () => {
  const before = (await ownerRules()).length
  const bad = (key: string, text: string) => ({ kind: "rule" as const, scope: "space" as const, key, text })
  const out = (await upload(claude, [
    bad("bad/empty", ""),
    bad("bad/no-case", "---\ntitle: No case\n---\nA rule for nobody in particular.\n"),
    bad("bad/everything", ruleFile("Everything", 'when:\n  commands: ["*"]', "A rule for every command.")),
    bad("bad/too-long", ruleFile("Too long", "when: always", "x".repeat(700))),
    { kind: "skill" as const, scope: "space" as const, key: "i104-empty", text: "---\nname: i104-empty\ndescription: Nothing.\n---\n<!-- to be written -->\n" },
  ])).body.results as { key: string; outcome: string; reason: string }[]
  expect(out.map((r) => r.outcome)).toEqual(["refused", "refused", "refused", "refused", "refused"])
  expect(out[1]!.reason).toContain("`when` is required")
  expect(out[2]!.reason).toContain("matches everything")
  expect(out[3]!.reason).toContain("at most 600 characters")
  expect(out.every((r) => r.reason.length > 0)).toBe(true)
  expect((await ownerRules()).length).toBe(before)
  expect((await ownerSkills()).some((s) => s.name === "i104-empty")).toBe(false)
})

it("I104: a skill folder with several changed files is one revision, and an upload that stops midway or fails a check changes nothing", async () => {
  const folder = (main: string, a: string, b: string) => ({ kind: "skill" as const, scope: "space" as const, key: "i104-runbook", text: skillFile("i104-runbook", `# Runbook\n${main}\n\nSee [the steps](references/steps.md) and [the checks](references/checks.md).`), files: [{ path: "references/steps.md", text: `# Steps\n${a}\n` }, { path: "references/checks.md", text: `# Checks\n${b}\n` }, { path: "scripts/run.sh" }] })
  expect((await upload(claude, [folder("First edition.", "Step one.", "Check one.")])).body.results).toMatchObject([{ outcome: "current" }])
  const id = (await ownerSkills()).find((s) => s.name === "i104-runbook")!.id
  const read = async (path: string) => (await find(codex, { path })).body.section?.text as string

  // Three files change together: one revision, and every part of it is the new one.
  expect((await upload(claude, [folder("Second edition.", "Step one, then two.", "Check one, then two.")])).body.results).toMatchObject([{ outcome: "current" }])
  expect((await revisions(id)).map((r) => r.state)).toEqual(["superseded", "current"])
  expect(await read("skills/i104-runbook")).toContain("Second edition.")
  expect(await read("skills/i104-runbook/references/steps")).toContain("then two")
  expect(await read("skills/i104-runbook/references/checks")).toContain("then two")

  // An upload cut off midway is not a revision.
  const whole = JSON.stringify({ entries: [{ kind: "skill", scope: "space", key: "i104-runbook", sha256: "0".repeat(64), text: folder("Third edition.", "x", "y").text, sources: ["claude-code:/skills/i104-runbook"] }] })
  expect((await uploadRaw(claude, whole.slice(0, Math.floor(whole.length / 2)))).status).toBe(400)
  expect((await revisions(id))).toHaveLength(2)
  expect(await read("skills/i104-runbook")).toContain("Second edition.")

  // A change that removes more than half of the text fails MASP's part of the regression check: kept, never current.
  const gutted = { ...folder("Second edition.", "Step one, then two.", "Check one, then two."), text: skillFile("i104-runbook", "# Runbook\nGone."), files: [] }
  expect((await upload(claude, [gutted])).body.results).toMatchObject([{ outcome: "failed", reason: expect.stringContaining("more than half") }])
  expect((await revisions(id)).map((r) => r.state)).toEqual(["superseded", "current", "failed"])
  expect(await read("skills/i104-runbook/references/steps")).toContain("then two")
})

it("I104: two Agents changing the same skill at once give one next revision and one conflict, and a read never waits or sees half a write", async () => {
  const text = (body: string) => skillFile("i104-shared", `# Shared\n${body}\n\n## Details\n${"A line of detail about the shared way of working. ".repeat(40)}`)
  const entry = (body: string) => ({ kind: "skill" as const, scope: "space" as const, key: "i104-shared", text: text(body) })
  expect((await upload(claude, [entry("The first way.")])).body.results).toMatchObject([{ outcome: "current" }])
  // The other host has the same folder: its manifest names the same text, so nothing is sent and its copy is noted.
  expect((await manifest(codex, [entry("The first way.")])).body.wanted).toEqual([])
  const id = (await ownerSkills()).find((s) => s.name === "i104-shared")!.id
  const conflictsBefore = ((await asOwner(base(), "/v1/conflicts")).body.conflicts as unknown[]).length

  // Both change it at once, and readers ask all the while.
  const reads: Promise<{ status: number; body: Record<string, any> }>[] = []
  const writes = [upload(claude, [entry("The way Claude Code wrote.")]), upload(codex, [entry("The way Codex wrote.")])]
  for (let i = 0; i < 12; i++) reads.push(find(codex, { path: "skills/i104-shared" }))
  const [a, b] = await Promise.all(writes)
  const outcomes = [a!.body.results[0].outcome, b!.body.results[0].outcome].sort()
  expect(outcomes).toEqual(["conflict", "current"])

  // Every read was answered, each with one whole revision: the old text or the new, never a mix and never an error.
  for (const read of await Promise.all(reads)) {
    expect(read.status).toBe(200)
    expect(["The first way.", "The way Claude Code wrote.", "The way Codex wrote."].filter((way) => (read.body.section.text as string).includes(way))).toHaveLength(1)
  }
  expect((await revisions(id)).map((r) => r.state).sort()).toEqual(["current", "failed", "superseded"])
  const conflicts = (await asOwner(base(), "/v1/conflicts")).body.conflicts as { state: string; found: string }[]
  expect(conflicts).toHaveLength(conflictsBefore + 1)
  expect(conflicts.at(-1)).toMatchObject({ state: "open", found: "met" })
  // The one that was changed apart changed nothing: the current text is the winner's, whole.
  const now = (await find(codex, { path: "skills/i104-shared" })).body.section.text as string
  expect(["The way Claude Code wrote.", "The way Codex wrote."].filter((way) => now.includes(way))).toHaveLength(1)
})
