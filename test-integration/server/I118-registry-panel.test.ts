import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { ruleFile, skillFile, texts, upload, type Entry, type Who } from "../helpers/library.js"

// LLD 17 §9.4 and §12 on the real server and the real dashboard page (I118, approved by the owner on 2026-12-24): the
// owner's Rules and Skills panel. The page's own rendering and control functions are taken out of the served page and
// run on the answers of the routes the page fetches, so what is checked is what the owner's browser would build: every
// entry, every waiting proposal with its text, what an Agent confirmed on a user's word first, conflicts, the check's
// counts, every field escaped, and controls that ask for nothing but the owner's routes.
let server: RunningServer
let claude: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i118"
const EVIL = '<img src=x onerror="alert(1)">'
const NPM = "In this project install every dependency with npm and commit the lock file it writes, because the build image has only that one package manager and nothing else is cached there."
const rule = (key: string, when: string, text: string): Entry => ({ kind: "rule", scope: "space", key, text: ruleFile(key.split("/").pop()!.replace(/-/g, " "), when, text) })
const release = (required: boolean) => ({ kind: "skill" as const, scope: "space" as const, key: "i118-release", sources: [`${SPACE}/.claude/skills/i118-release`], text: `---\nname: i118-release\ndescription: 'Releasing ${EVIL}'\n---\n# Releasing\n\n## Publishing\n<!-- masp: when.commands ["npm publish*"]${required ? "; required" : ""} -->\nRun the dry run first.\n` })
type Panel = { nav: number; carried: string; proposals: string; rules: string; skills: string; conflicts: string; checks: string }
type Page = { registryPanel: (d: unknown) => Panel; registryDetail: (skill: unknown, d: unknown) => string; registryAction: (act: string, text?: string) => { url: string; body: Record<string, unknown> } | undefined }
let page: Page
const data = async () => {
  const [rules, skills, conflicts, checks] = await Promise.all(["/v1/rules", "/v1/skills", "/v1/conflicts", "/v1/rules/checks"].map((p) => asOwner(base(), p)))
  return { rules: rules!.body.rules as { id: string; path: string; state: string }[], skills: skills!.body.skills as { id: string; name: string }[], conflicts: conflicts!.body.conflicts as { id: string; state: string }[], checks: checks!.body.agents as unknown[] }
}
const acts = (html: string) => [...html.matchAll(/data-registry-act="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"))
const press = async (act: string, text?: string) => { const q = page.registryAction(act, text)!; return asOwner(base(), q.url, q.body) }

beforeAll(async () => {
  server = await startServer()
  claude = { base: base(), platform: "claude-code", agent: await registerAgent(base(), "claude-code", "i118-claude", SPACE) }
  expect((await upload(claude, [
    rule("release/owner-authorizes", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's authorization."),
    rule("tools/use-npm", 'when:\n  commands: ["* install*"]', NPM),
    rule("tools/use-pnpm", 'when:\n  commands: ["* install*"]', NPM.replace("with npm", "with pnpm")),
  ])).status).toBe(200)
  const listed = (await asOwner(base(), "/v1/rules")).body.rules as { id: string; path: string }[]
  // One confirmed on a user's word, carried by the agent; two by the owner.
  for (const r of listed) expect((await asOwner(base(), `/v1/rules/${r.id}/confirm`, r.path === "release/owner-authorizes" ? { carried_by: claude.agent } : {})).status).toBe(200)
  // A proposal that waits, whose text tries to be markup; a skill whose description does; a change that loosens it.
  expect((await upload(claude, [rule("notes/markup", "when: always", `Write ${EVIL} nowhere.`)])).status).toBe(200)
  expect((await upload(claude, [release(true)])).body.results).toMatchObject([{ outcome: "current" }])
  expect((await upload(claude, [release(false)])).body.results).toMatchObject([{ outcome: "failed" }])
  await texts(claude, { rules: ["rules/release/owner-authorizes"], counts: { run: 7, found: 2, late: 1, skipped: 0 } } as never)
}, 60_000)
afterAll(async () => { await server?.stop() })

it("I118: the page has the panel, fetches only the owner's registry routes for it, and its script parses", async () => {
  const html = await (await fetch(base() + "/")).text()
  expect(html).toContain('id="view-registry"')
  expect(html).toContain('<a href="#registry" data-view="registry">Rules &amp; Skills')
  for (const path of ['get("/v1/rules")', 'get("/v1/skills")', 'get("/v1/conflicts")', 'get("/v1/rules/checks")']) expect(html).toContain(path)
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!
  expect(() => new Function(script)).not.toThrow()
  // The panel's own functions, as served.
  const block = script.slice(script.indexOf("// <registry-pure>"), script.indexOf("// </registry-pure>"))
  const escLine = script.split("\n").find((l) => l.startsWith("const esc = "))!
  page = new Function(`${escLine}\nconst full = (at) => new Date(at).toISOString();\n${block}\nreturn { registryPanel, registryDetail, registryAction };`)() as Page
  expect(block).not.toContain("subspaces")
  // An Agent reads none of what the panel is built from.
  for (const path of ["/v1/conflicts", "/v1/rules/checks"]) expect((await fetch(base() + path, { headers: authHeaders(base(), claude.agent, "claude-code") })).status).toBe(403)
})

it("I118: the panel shows every entry, the waiting proposal with its exact text, what an agent carried first, the conflict and the check, with every field escaped", async () => {
  const d = await data()
  const p = page.registryPanel(d)
  // What an Agent confirmed on a user's word, with who carried it and the control that undoes it.
  expect(p.carried).toContain("<strong>rules/release/owner-authorizes</strong>")
  expect(p.carried).toContain(`<td>${claude.agent}</td>`)
  expect(p.carried).not.toContain("tools/use-npm")
  expect(acts(p.carried)).toEqual([`rule:block:${d.rules.find((r) => r.path === "release/owner-authorizes")!.id}`])
  // The waiting proposal: its exact text, escaped; its author; one control to confirm it. Counted in the navigation
  // with the open conflict.
  expect(p.proposals).toContain("New rule rules/notes/markup")
  expect(p.proposals).toContain("<pre>Write &lt;img src=x onerror=&quot;alert(1)&quot;&gt; nowhere.</pre>")
  expect(p.proposals).toContain(`found by ${claude.agent}`)
  expect(p.nav).toBe(2)
  // Every rule and skill, with its counts; the skill's description escaped; the change that waits, with its reason.
  for (const path of ["release/owner-authorizes", "tools/use-npm", "tools/use-pnpm", "notes/markup"]) expect(p.rules).toContain(`<strong>rules/${path}</strong>`)
  expect(p.rules).toMatch(/rules\/release\/owner-authorizes<\/strong><\/td><td>space c:\/src\/i118<\/td><td>active<\/td><td>owner authorizes<\/td><td>1<\/td>/)
  expect(p.rules).toMatch(/rules\/notes\/markup<\/strong><\/td><td>space c:\/src\/i118<\/td><td>proposed<\/td>/)
  expect(p.skills).toContain("<strong>skills/i118-release</strong>")
  expect(p.skills).toContain("Releasing &lt;img src=x onerror=&quot;alert(1)&quot;&gt;")
  expect(p.skills).toContain("A change waits for a permission: it drops the required mark of &quot;publishing&quot;")
  // The conflict, with the two answers the owner can give; the check's counts.
  expect(p.conflicts).toMatch(/<td>rules\/tools\/use-p?npm<\/td><td>rules\/tools\/use-p?npm<\/td><td>marked<\/td><td>open<\/td>/)
  expect(p.checks).toMatch(/<td>@i118-claude<\/td><td>claude-code<\/td><td>7<\/td><td>2<\/td><td>1<\/td><td>0<\/td>/)
  // Nothing a file brought is markup in the page.
  for (const part of [p.carried, p.proposals, p.rules, p.skills, p.conflicts, p.checks]) { expect(part).not.toContain("<img"); expect(part).not.toContain('onerror="') }
})

it("I118: every control asks for one of the owner's routes, and each does what it says", async () => {
  let d = await data()
  let p = page.registryPanel(d)
  const all = [p.carried, p.proposals, p.rules, p.skills, p.conflicts].flatMap(acts)
  expect(all.length).toBeGreaterThan(10)
  for (const act of all.filter((a) => !a.startsWith("skill:show:"))) expect(page.registryAction(act, "x")!.url, act).toMatch(/^\/v1\/(rules|skills|conflicts)\/[A-Za-z0-9_%.-]+\/(confirm|block|unblock|retire|revert|settle)$/)
  expect(page.registryAction("rule:delete:x")).toBeUndefined()
  expect(page.registryAction("subspace:read:x")).toBeUndefined()

  // Confirm the waiting proposal; block what the agent carried, and let it back.
  expect((await press(acts(p.proposals)[0]!)).status).toBe(200)
  expect((await press(acts(p.carried)[0]!)).body).toMatchObject({ state: "blocked" })
  d = await data(); p = page.registryPanel(d)
  expect(p.proposals).toBe("")
  expect(p.carried).toBe("")
  const letBack = acts(p.rules).find((a) => a.startsWith("rule:unblock:"))!
  expect((await press(letBack)).body).toMatchObject({ state: "active" })
  // Allow the change that loosens the skill; then go back to the first revision from the skill's own list.
  expect((await press(acts(p.skills).find((a) => a.startsWith("skill:confirm:"))!)).body).toMatchObject({ state: "current" })
  const skill = d.skills.find((s) => s.name === "i118-release")!
  const detail = page.registryDetail(skill, (await asOwner(base(), `/v1/skills/${skill.id}`)).body)
  expect(detail).toContain(`copy on claude-code: ${SPACE}/.claude/skills/i118-release`)
  const back = acts(detail).find((a) => a.startsWith("skill:revert:"))!
  expect((await press(back)).body).toMatchObject({ ok: true })
  // Settle the conflict with the owner's own answer.
  const settle = acts(p.conflicts)[0]!
  expect((await press(settle, "Use the one named here.")).body).toMatchObject({ ok: true })
  d = await data(); p = page.registryPanel(d)
  expect(p.conflicts).toMatch(/<td>settled<\/td><td><\/td><td>rules\/settled\/[^<]+<\/td><td><\/td>/)
  expect(p.nav).toBe(0)
  expect(p.skills).not.toContain("A change waits for a permission")
})
