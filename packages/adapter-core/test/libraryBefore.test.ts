import { expect, it } from "vitest"
import { TASK_STEP, type CheckTextsRequest, type KeyTable } from "@masp/shared"
import { LibraryHooks, memoryCheckState, toolCallOf, type LibraryClient } from "../src/check.js"

// LibraryHooks.before (LLD 17 §4.4, §6.4 to §7.7), with prompt, end and table: the check as every host's hooks run it.
const TABLE: KeyTable = {
  version: "v1",
  rules: [
    { id: "r1", path: "rules/release/tag-check", scope: "space", when: { commands: ["git tag v*"] }, enforce: false, verify: "The tag matches package.json." },
    { id: "r2", path: "rules/release/owner-authorizes", scope: "space", when: { commands: ["npm publish*"] }, enforce: true, verify: null },
    { id: "r3", path: "rules/skills/check-first", scope: "all", when: { updates: ["skills/**"] }, enforce: false, verify: null },
    { id: "r4", path: "rules/release/dry-run", scope: "space", when: { tasks: ["release"] }, enforce: false, verify: null },
    { id: "r5", path: "rules/data/migrations", scope: "space", when: { words: ["migration*"] }, enforce: false, verify: null },
  ],
  sections: [
    { skill: "s1", path: "skills/release/npm/before-you-tag", scope: "space", keys: { commands: ["git tag v*"] }, derived: false, required: false, inject: false },
    { skill: "s1", path: "skills/release/npm/publishing", scope: "space", keys: { commands: ["npm publish*"] }, derived: false, required: true, inject: false },
  ],
  skills: [{ name: "release-npm", path: "skills/release/npm", update: ["rules/release/dry-run"] }],
}
const TEXT: Record<string, string> = { "rules/release/tag-check": "A tag is the version.", "rules/release/owner-authorizes": "The owner authorizes.", "rules/skills/check-first": "Check a skill before you change it.", "rules/release/dry-run": "Dry run first.", "rules/data/migrations": "Migrations are reversible." }

function setup(over: Partial<LibraryClient> = {}) {
  const asked: CheckTextsRequest[] = [], tables: (string | undefined)[] = []
  const read = new Set<string>()
  const t = { now: 0 }
  const client: LibraryClient = {
    catalogueManifest: async () => ({ wanted: [] }),
    catalogueUpload: async () => [],
    keyTable: async (_agent, version) => { tables.push(version); return version === TABLE.version ? "same" : TABLE },
    checkTexts: async (_agent, request) => {
      asked.push(request)
      return { texts: Object.fromEntries((request.rules ?? []).filter((p) => TEXT[p]).map((p) => [p, TEXT[p]!])), read: [...(request.sections ?? []), ...(request.missed ?? [])].filter((p) => read.has(p)) }
    },
    ...over,
  }
  const hooks = new LibraryHooks({ client, state: memoryCheckState(), home: "/home/ana", now: () => t.now })
  const run = (command: string) => hooks.before("ses", "agt", "/repo", toolCallOf("Bash", { command }))
  return { hooks, run, asked, tables, read, t }
}

it("hands a rule over once in a context and points to a section once, and asks MainSpace nothing when nothing applies", async () => {
  const { run, asked, tables, t } = setup()
  // A context's first command asks only whether a task was stated (MainSpace says nothing of it here, so no line).
  expect(await run("ls -la")).toEqual({ text: "", hold: false })
  expect(asked).toEqual([{ stated: true }])
  expect(await run("git tag v1.2.3")).toEqual({ hold: false, text: '[MASP rule] rules/release/tag-check: A tag is the version.\n[MASP skill] skills/release/npm/before-you-tag applies to this action. Read it first: masp_tool_find {path: "skills/release/npm/before-you-tag"}' })
  expect(asked.at(-1)).toEqual({ rules: ["rules/release/tag-check"], sections: ["skills/release/npm/before-you-tag"] })
  expect(await run("git tag v1.2.4")).toEqual({ text: "", hold: false })
  expect(asked).toHaveLength(2)
  // The keys are used as they are for a few seconds, then MainSpace is asked whether they changed.
  expect(tables).toEqual([undefined])
  t.now = 6_000
  await run("ls")
  expect(tables).toEqual([undefined, "v1"])
})

it("holds an action back once for an enforced rule and a required section, and counts a second attempt left unread as a miss", async () => {
  const { run, asked, read } = setup()
  const first = await run("npm publish --tag next")
  expect(first.hold).toBe(true)
  expect(first.text).toContain("[MASP rule] rules/release/owner-authorizes: The owner authorizes.")
  expect(first.text).toContain("[MASP skill] skills/release/npm/publishing applies to this action.")
  expect(asked[0]).toEqual({ stated: true, rules: ["rules/release/owner-authorizes"], sections: ["skills/release/npm/publishing"], enforced: ["rules/release/owner-authorizes"], blocked: ["skills/release/npm/publishing"] })
  // The second attempt runs. The section was not read: MainSpace is told once, and then never asked about it again.
  expect(await run("npm publish --tag next")).toEqual({ text: "", hold: false })
  expect(asked[1]).toEqual({ missed: ["skills/release/npm/publishing"] })
  await run("npm publish --tag next")
  expect(asked).toHaveLength(2)
  // A section this context has read is neither pointed to nor held back for.
  const other = setup()
  other.read.add("skills/release/npm/publishing")
  expect(await other.hooks.before("ses2", "agt", "/repo", toolCallOf("Bash", { command: "npm publish" }), true)).toMatchObject({ hold: true, text: "[MASP rule] rules/release/owner-authorizes: The owner authorizes." })
})

it("holds a write to a skill back once with its update rules, the ones it cites first, and a write to a rule file with one line", async () => {
  const { hooks } = setup()
  const write = (path: string) => hooks.before("ses", "agt", "/repo", toolCallOf("Write", { file_path: path }))
  const first = await write("/home/ana/.agents/skills/release-npm/SKILL.md")
  expect(first).toEqual({ hold: true, text: "[MASP rule] rules/release/dry-run: Dry run first.\n[MASP rule] rules/skills/check-first: Check a skill before you change it." })
  expect(await write("/home/ana/.agents/skills/release-npm/SKILL.md")).toEqual({ text: "", hold: false })
  const rule = await write("/home/ana/.agents/rules/release/new-rule.md")
  expect(rule).toEqual({ hold: true, text: "[MASP] rules/release/new-rule is a rule. A rule changes only with your user's permission: ask your user first, with the exact text you want. If your user has already said yes, write the file, then carry out their yes: masp rule confirm rules/release/new-rule" })
  expect(await write("/home/ana/.agents/rules/release/new-rule.md")).toEqual({ text: "", hold: false })
  // A settlement the Agent was told to write is not held back.
  expect(await write("/home/ana/.agents/rules/settled/package-manager.md")).toEqual({ text: "", hold: false })
})

it("holds nothing back where the host cannot refuse the call, adds nothing when MainSpace cannot be reached, and never checks MASP's own tools", async () => {
  const { hooks } = setup()
  expect(await hooks.before("ses", "agt", "/repo", toolCallOf("Bash", { command: "npm publish" }), false)).toMatchObject({ hold: false, text: expect.stringContaining("rules/release/owner-authorizes") })
  const down = setup({ checkTexts: async () => undefined })
  expect(await down.run("git tag v1")).toEqual({ text: "", hold: false })
  const none = setup({ keyTable: async () => undefined })
  expect(await none.run("git tag v1")).toEqual({ text: "", hold: false })
  expect(await hooks.before("ses", "agt", "/repo", toolCallOf("mcp__masp__masp_tool_find", { path: "rules" }))).toEqual({ text: "", hold: false })
})

it("gives a prompt the rules whose words it says, and a turn's end the verifications of the rules given in it, once", async () => {
  const { hooks, run, asked } = setup()
  expect(await hooks.prompt("ses", "agt", "plan the database migration")).toBe("[MASP rule] rules/data/migrations: Migrations are reversible.")
  expect(await hooks.prompt("ses", "agt", "another migration")).toBe("")
  expect(await hooks.end("ses", "agt")).toBe("")
  await run("git tag v2")
  expect(await hooks.end("ses", "agt")).toBe("[MASP] Before you finish, verify: rules/release/tag-check: The tag matches package.json.")
  // The same request says how many checks ran since MainSpace was last told.
  expect(asked.at(-1)).toEqual({ ending: true, verified: ["rules/release/tag-check"], counts: { run: 1, found: 1, late: 0, skipped: 0 } })
  expect(await hooks.end("ses", "agt")).toBe("")
  // A new turn starts with nothing to verify, and a rule already in the context is not given again.
  await hooks.prompt("ses", "agt", "next")
  await run("git tag v3")
  await run("ls")
  expect(await hooks.end("ses", "agt")).toBe("")
  expect(asked.at(-1)).toEqual({ ending: true, counts: { run: 2, found: 0, late: 0, skipped: 0 } })
  // Nothing checked since: nothing is said.
  const before = asked.length
  await hooks.end("ses", "agt")
  expect(asked).toHaveLength(before)
  // A new context keeps the counts and forgets what was handed over; a check that ran after its call is counted late.
  await hooks.start("ses", "agt", "/repo", true)
  await hooks.before("ses", "agt", "/repo", toolCallOf("Bash", { command: "git tag v4" }), false)
  await hooks.end("ses", "agt")
  expect(asked.at(-1)).toMatchObject({ counts: { run: 1, found: 1, late: 1, skipped: 0 } })
})

it("hands two rules marked as a possible conflict over together, with the one line, once in a context", async () => {
  const table: KeyTable = {
    version: "c1",
    rules: [
      { id: "a", path: "rules/tools/use-npm", scope: "all", when: { commands: ["npm install*"] }, enforce: false, verify: null },
      { id: "b", path: "rules/tools/use-pnpm", scope: "all", when: { commands: ["pnpm install*"] }, enforce: false, verify: null },
    ],
    sections: [], skills: [], conflicts: [{ id: "cfl_1", a: "rules/tools/use-npm", b: "rules/tools/use-pnpm" }],
  }
  const asked: CheckTextsRequest[] = []
  const answer = (asker: string | null): LibraryClient => ({
    catalogueManifest: async () => ({ wanted: [] }), catalogueUpload: async () => [], keyTable: async () => table,
    checkTexts: async (_agent, request) => { asked.push(request); return { texts: Object.fromEntries((request.rules ?? []).map((p) => [p, `Text of ${p}.`])), read: [], conflicts: Object.fromEntries((request.conflicts ?? []).map((id) => [id, { asker }])) } },
  })
  // Only the npm rule's command comes up: the other rule of the pair comes with it, and this Agent is the one to ask.
  const first = new LibraryHooks({ client: answer(null), state: memoryCheckState(), home: "/home/ana" })
  const out = await first.before("ses", "agt", "/repo", toolCallOf("Bash", { command: "npm install" }))
  expect(out.text.split("\n")).toEqual([
    "[MASP rule] rules/tools/use-npm: Text of rules/tools/use-npm.",
    "[MASP rule] rules/tools/use-pnpm: Text of rules/tools/use-pnpm.",
    '[MASP] rules/tools/use-npm and rules/tools/use-pnpm may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then write the answer as a rule in .agents/rules/settled/ with "settles: [rules/tools/use-npm, rules/tools/use-pnpm]".',
  ])
  expect(asked[0]).toEqual({ stated: true, rules: ["rules/tools/use-npm", "rules/tools/use-pnpm"], conflicts: ["cfl_1"] })
  expect((await first.before("ses", "agt", "/repo", toolCallOf("Bash", { command: "pnpm install" }))).text).toBe("")
  // Another Agent, while the first is asking, is told who is.
  const second = new LibraryHooks({ client: answer("@claude-aaaa"), state: memoryCheckState(), home: "/home/ana" })
  expect((await second.before("ses2", "agt2", "/repo", toolCallOf("Bash", { command: "pnpm install" }))).text).toContain("@claude-aaaa is asking its user about this; until it is settled, do what both allow.")
})

it("asks once a context, at its first edit or command, whether a task was stated, and gives the one task line when none was", async () => {
  let stated = false
  const { hooks, run, asked } = setup({ checkTexts: async (_agent, request) => { asked.push(request); return { texts: {}, read: [], ...(request.stated ? { stated } : {}) } } })
  // A read and MASP's own tools are no action: nothing is asked.
  await hooks.before("ses", "agt", "/repo", toolCallOf("Read", { file_path: "/repo/a.ts" }))
  await hooks.before("ses", "agt", "/repo", toolCallOf("mcp__masp__masp_tool_find", { task: "cut the release" }))
  expect(asked).toEqual([])
  expect(await run("ls")).toEqual({ text: TASK_STEP, hold: false })
  expect(asked).toEqual([{ stated: true }])
  // Once a context, never held back and never repeated.
  expect(await run("ls")).toEqual({ text: "", hold: false })
  expect(asked).toHaveLength(1)
  // A new context (a compaction) asks again; a context that stated its task is told nothing.
  await hooks.start("ses", "agt", "/repo", true)
  stated = true
  expect(await hooks.before("ses", "agt", "/repo", toolCallOf("Write", { file_path: "/repo/a.ts" }))).toEqual({ text: "", hold: false })
  expect(asked.at(-1)).toEqual({ stated: true })
})

it("says nothing of tasks while the Agent's set holds no rule and no skill", async () => {
  const { run, asked } = setup({ keyTable: async () => ({ version: "v0", rules: [], sections: [], skills: [] }) })
  expect(await run("ls")).toEqual({ text: "", hold: false })
  expect(asked).toEqual([])
})
