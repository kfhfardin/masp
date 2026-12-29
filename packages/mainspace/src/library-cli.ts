import { readFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"
import { spaceOf } from "@masp/shared"
import { json } from "./send.js"

// `masp rule | skill | conflict` (LLD 17 §9.4, §6.2, §9.2): the owner's view and controls of the registry of rules and
// skills, over the same HTTP the dashboard uses. `rule confirm` is how a proposal takes force: the owner's own word, or
// the user's yes carried by the Agent that asked (`--carried-by`), which the record then names. No command takes a
// credential, and none runs anything an entry names.

type Rule = { id: string; scope: string; space_key: string; path: string; state: string; title: string | null; confirmed_revision: string | null; delivered: number; verified: number; enforced: number; proposal: { revision: string; title: string; text: string; author_agent: string | null; source_path: string | null; waits_for: string[] } | null }
type Skill = { id: string; scope: string; space_key: string; name: string; path: string; state: string; description: string | null; revisions: number; hinted: number; read: number; required_blocks: number; misses: number; absent: boolean; switched_off: string[]; held: { revision: string; reason: string | null } | null }
type Conflict = { id: string; kind: string; a: string; b: string; found: string; state: string; asker: string | null; settlement: string | null }
type Out = (line: string) => void

const flag = (argv: string[], name: string): string | undefined => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const where = (e: { scope: string; space_key: string }) => (e.scope === "all" ? "all" : `space ${e.space_key}`)
const fail = (r: { status: number; body: { error?: string; hint?: string } | null }): number => { console.error(`${r.body?.error ?? `HTTP ${r.status}`}${r.body?.hint ? `: ${r.body.hint}` : ""}`); return 1 }
const post = (server: string, path: string, body: Record<string, unknown> = {}) => json<{ error?: string; hint?: string } & Record<string, unknown>>(`${server}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

// One entry by its id, its place in the tree (`rules/release/no-retag`, `skills/release/npm`) or, for a skill, its name.
// A place that two spaces have needs `--space <directory>`.
function pick<T extends { id: string; scope: string; space_key: string; path: string; name?: string }>(all: T[], branch: "rules" | "skills", named: string, space: string | undefined): T | string {
  const path = named.startsWith(`${branch}/`) ? named.slice(branch.length + 1) : named
  let found = all.filter((e) => e.id === named || e.path === path || e.name === named)
  if (space) found = found.filter((e) => e.scope === "all" || e.space_key === spaceOf(space).key)
  if (found.length === 1) return found[0]!
  return found.length === 0 ? `nothing at ${named}` : `${named} is in more than one space; name one with --space <directory>: ${found.map(where).join(", ")}`
}

const proposalLines = (rule: Rule): string[] => [
  `${rule.confirmed_revision ? "change to" : "new rule"} rules/${rule.path}  (${where(rule)})  ${rule.proposal!.title}`,
  `  from ${rule.proposal!.source_path ?? "the owner"}${rule.proposal!.author_agent ? `, found by ${rule.proposal!.author_agent}` : ""}`,
  ...rule.proposal!.text.split("\n").map((l) => `  | ${l}`),
  ...(rule.proposal!.waits_for.length ? [`  cannot be confirmed yet: it cites what MASP does not hold: ${rule.proposal!.waits_for.join(", ")}`] : []),
]

async function ruleCommand(server: string, argv: string[], out: Out): Promise<number> {
  const [sub, named] = argv[1]?.startsWith("--") ? [argv[0], undefined] : argv
  const listed = await json<{ rules: Rule[]; error?: string }>(`${server}/v1/rules`)
  if (listed.status !== 200) return fail(listed)
  const rules = listed.body.rules, space = flag(argv, "--space"), carried = flag(argv, "--carried-by")
  if (sub === "list") {
    if (argv.includes("--json")) { out(JSON.stringify(rules)); return 0 }
    if (rules.length === 0) { out("no rules"); return 0 }
    for (const r of rules) out(`rules/${r.path.padEnd(36)}  ${(r.confirmed_revision ? r.state : "proposed").padEnd(8)}  ${where(r)}  delivered ${r.delivered}, verified ${r.verified}, held back ${r.enforced}${r.proposal && r.confirmed_revision ? "  (a change waits)" : ""}`)
    const waiting = rules.filter((r) => r.proposal && r.state !== "retired").length
    if (waiting) out(`${waiting} proposal${waiting === 1 ? "" : "s"} wait${waiting === 1 ? "s" : ""} for you: masp rule confirm`)
    return 0
  }
  if (sub === "add" && named) {
    const file = flag(argv, "--file")
    let text: string
    try { text = readFileSync(file ?? "", "utf8") } catch { console.error("usage: masp rule add <path> --file <rule file> [--space <directory>]"); return 2 }
    const r = await post(server, "/v1/rules", { scope: space ? "space" : "all", ...(space ? { space_key: spaceOf(space).key } : {}), path: named.replace(/^rules\//, ""), text })
    if (r.status !== 200) return fail(r)
    out(`rules/${named.replace(/^rules\//, "")} is in force (${space ? `space ${spaceOf(space).key}` : "all"})`)
    return 0
  }
  if (sub === "confirm" && !named) {
    // Every waiting proposal together, each with its exact text, for one answer (§6.2).
    const waiting = rules.filter((r) => r.proposal && r.state !== "retired")
    if (waiting.length === 0) { out("no proposal waits"); return 0 }
    for (const r of waiting) for (const line of proposalLines(r)) out(line)
    let yes = argv.includes("--yes")
    if (!yes && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      yes = /^y(es)?$/i.test((await rl.question(`Put ${waiting.length === 1 ? "this rule" : `these ${waiting.length} rules`} in force? [y/N] `)).trim())
      rl.close()
    }
    if (!yes) { out(`${waiting.length} proposal${waiting.length === 1 ? "" : "s"} still wait${waiting.length === 1 ? "s" : ""}: nothing was confirmed (answer y, or pass --yes)`); return 3 }
    let failed = 0
    for (const r of waiting) {
      const done = await post(server, `/v1/rules/${r.id}/confirm`, { revision: r.proposal!.revision, ...(carried ? { carried_by: carried } : {}) })
      if (done.status === 200) out(`in force: rules/${r.path}`)
      else { failed++; out(`not confirmed: rules/${r.path}: ${done.body?.hint ?? done.body?.error ?? `HTTP ${done.status}`}`) }
    }
    return failed ? 1 : 0
  }
  if (!named || !sub || !["show", "confirm", "block", "unblock", "retire"].includes(sub)) { console.error("usage: masp rule list [--json] | show <rule> | add <path> --file <file> [--space <dir>] | confirm [<rule>] [--carried-by <agent id>] [--yes] | block|unblock|retire <rule>"); return 2 }
  const rule = pick(rules, "rules", named, space)
  if (typeof rule === "string") { console.error(rule); return 1 }
  if (sub === "show") {
    out(`rules/${rule.path}  ${rule.confirmed_revision ? rule.state : "proposed, in force for nobody"}  (${where(rule)})  ${rule.title ?? ""}`)
    out(`  delivered ${rule.delivered}, verified ${rule.verified}, held back ${rule.enforced}`)
    if (rule.proposal) for (const line of proposalLines(rule)) out(line)
    return 0
  }
  if (sub === "confirm") {
    // One rule: the owner's word, or the user's yes carried by the Agent named here. The answer is always the user's.
    if (!rule.proposal) { out(`rules/${rule.path} has no proposal waiting`); return 0 }
    const done = await post(server, `/v1/rules/${rule.id}/confirm`, { revision: rule.proposal.revision, ...(carried ? { carried_by: carried } : {}) })
    if (done.status !== 200) return fail(done)
    out(`in force: rules/${rule.path}${carried ? ` (the user's yes, carried by ${carried})` : ""}`)
    return 0
  }
  const done = await post(server, `/v1/rules/${rule.id}/${sub}`)
  if (done.status !== 200) return fail(done)
  out(`rules/${rule.path}: ${sub === "block" ? "blocked: no agent gets it until you let it back (masp rule unblock)" : sub === "unblock" ? "in force again" : "retired for good; its revisions are kept"}`)
  return 0
}

type AuditRow = { at: number; agent: string; platform: string | null; task: string | null; skill: string; read: boolean; used: string; why: string; update: string; evidence?: string; revision?: string }
type AuditCounts = { skill_path: string; reports: number; read: number; used: number; part: number; unused: number; update_needed: number; updated: number; last_at: number }
const SINCE = /^(\d+)([hd])$/

// `masp skill audit [<skill>] [--agent <handle>] [--since 24h] [--json]` (§7.8): per skill, what the agents reported, then
// the newest reports with their reasons and evidence.
async function auditCommand(server: string, argv: string[], out: Out): Promise<number> {
  const named = argv[1] && !argv[1].startsWith("--") ? argv[1] : undefined
  const sinceArg = flag(argv, "--since"), m = sinceArg ? SINCE.exec(sinceArg) : null
  if (sinceArg && !m) { console.error("usage: masp skill audit [<skill>] [--agent <handle>] [--since <n>h|<n>d] [--json]"); return 2 }
  const q = new URLSearchParams()
  if (named) q.set("skill", named.startsWith("skills/") ? named : `skills/${named}`)
  if (flag(argv, "--agent")) q.set("agent", flag(argv, "--agent")!)
  if (m) q.set("since", String(Date.now() - Number(m[1]) * (m[2] === "h" ? 3_600_000 : 86_400_000)))
  const got = await json<{ skills: AuditCounts[]; reports: AuditRow[]; error?: string }>(`${server}/v1/skills/audit?${q}`)
  if (got.status !== 200) return fail(got)
  if (argv.includes("--json")) { out(JSON.stringify(got.body)); return 0 }
  const counts = named ? got.body.skills.filter((s) => s.skill_path === q.get("skill") || s.skill_path.startsWith(`${q.get("skill")}/`)) : got.body.skills
  if (!counts.length && !got.body.reports.length) { out("no reports"); return 0 }
  for (const s of counts) out(`${s.skill_path.padEnd(44)}  reports ${s.reports}  read ${s.read}  used ${s.used}  in part ${s.part}  not used ${s.unused}  updates asked ${s.update_needed}, made ${s.updated}`)
  if (got.body.reports.length) out("")
  for (const r of got.body.reports) {
    out(`${new Date(r.at).toISOString().slice(0, 16).replace("T", " ")}  ${r.agent} (${r.platform ?? "?"})  ${r.skill}  read ${r.read ? "yes" : "no"}, used ${r.used}, update ${r.update === "needed" ? "needed" : "not needed"}${r.revision ? `, made: ${r.revision}` : ""}`)
    if (r.task) out(`  task: ${r.task}`)
    out(`  why: ${r.why}`)
    if (r.evidence) out(`  evidence: ${r.evidence}`)
  }
  return 0
}

async function skillCommand(server: string, argv: string[], out: Out): Promise<number> {
  const [sub, named, revision] = argv
  if (sub === "audit") return auditCommand(server, argv, out)
  const listed = await json<{ skills: Skill[]; error?: string }>(`${server}/v1/skills`)
  if (listed.status !== 200) return fail(listed)
  const skills = listed.body.skills, space = flag(argv, "--space"), carried = flag(argv, "--carried-by")
  if (sub === "list") {
    if (argv.includes("--json")) { out(JSON.stringify(skills)); return 0 }
    if (skills.length === 0) { out("no skills"); return 0 }
    for (const s of skills) out(`skills/${s.path.padEnd(36)}  ${(s.absent ? "absent" : s.state).padEnd(8)}  ${where(s)}  r${s.revisions}  pointed ${s.hinted}, read ${s.read}, held back ${s.required_blocks}, misses ${s.misses}${s.held ? "  (a change waits for a permission)" : ""}${s.switched_off.length ? `  (${s.switched_off.length} derived key${s.switched_off.length === 1 ? "" : "s"} switched off)` : ""}`)
    return 0
  }
  if (!named || !sub || !["show", "confirm", "revert", "block", "unblock", "retire"].includes(sub)) { console.error("usage: masp skill list [--json] | show <skill> | audit [<skill>] [--agent <handle>] [--since 24h] [--json] | confirm <skill> [--carried-by <agent id>] | revert <skill> <revision> | block|unblock|retire <skill>"); return 2 }
  const skill = pick(skills, "skills", named, space)
  if (typeof skill === "string") { console.error(skill); return 1 }
  if (sub === "show") {
    const detail = await json<{ revisions: { id: string; state: string; regression: string | null; author_agent: string | null; created_at: number }[]; sources: { platform: string; path: string; revision_id: string | null }[]; error?: string }>(`${server}/v1/skills/${skill.id}`)
    if (detail.status !== 200) return fail(detail)
    out(`skills/${skill.path}  ${skill.absent ? "absent from every folder" : skill.state}  (${where(skill)})  ${skill.description ?? ""}`)
    for (const r of detail.body.revisions) out(`  ${r.id}  ${r.state.padEnd(10)}  ${new Date(r.created_at).toISOString().slice(0, 16).replace("T", " ")}  ${r.author_agent ?? "owner"}${r.regression ? `  ${r.regression}` : ""}`)
    for (const s of detail.body.sources) out(`  copy on ${s.platform}: ${s.path}${s.revision_id ? `  holds ${s.revision_id}` : ""}`)
    for (const key of skill.switched_off) out(`  derived key switched off: ${key}`)
    return 0
  }
  if (sub === "revert") {
    if (!revision || revision.startsWith("--")) { console.error("usage: masp skill revert <skill> <revision>"); return 2 }
    const done = await post(server, `/v1/skills/${skill.id}/revert`, { revision })
    if (done.status !== 200) return fail(done)
    out(`skills/${skill.path}: reverted to ${revision}; the copies on disk keep the later text, which changes nothing`)
    return 0
  }
  if (sub === "confirm") {
    // Only for a change that loosens the skill (§7.7): the revision that was held back, as it was written.
    const done = await post(server, `/v1/skills/${skill.id}/confirm`, { ...(skill.held ? { revision: skill.held.revision } : {}), ...(carried ? { carried_by: carried } : {}) })
    if (done.status !== 200) return fail(done)
    out(`skills/${skill.path}: the change is current${carried ? ` (the user's permission, carried by ${carried})` : ""}`)
    return 0
  }
  const done = await post(server, `/v1/skills/${skill.id}/${sub}`)
  if (done.status !== 200) return fail(done)
  out(`skills/${skill.path}: ${sub === "block" ? "blocked: no agent is pointed to it or finds it until you let it back (masp skill unblock)" : sub === "unblock" ? "in force again" : "retired for good; its revisions are kept"}`)
  return 0
}

async function conflictCommand(server: string, argv: string[], out: Out): Promise<number> {
  const [sub, id] = argv
  if (sub === "list") {
    const listed = await json<{ conflicts: Conflict[]; error?: string }>(`${server}/v1/conflicts`)
    if (listed.status !== 200) return fail(listed)
    if (argv.includes("--json")) { out(JSON.stringify(listed.body.conflicts)); return 0 }
    if (listed.body.conflicts.length === 0) { out("no conflicts"); return 0 }
    for (const c of listed.body.conflicts) out(`${c.id}  ${c.state.padEnd(7)}  ${c.a}  and  ${c.b}${c.asker ? `  (${c.asker} is asking its user)` : ""}${c.settlement ? `  settled by ${c.settlement}` : ""}`)
    return 0
  }
  const text = flag(argv, "--text"), holds = flag(argv, "--holds")
  if (sub !== "settle" || !id || !text) { console.error('usage: masp conflict list [--json] | settle <id> --text "<the answer>" [--holds rules/<path>]'); return 2 }
  const done = await post(server, `/v1/conflicts/${encodeURIComponent(id)}/settle`, { text, ...(holds ? { holds } : {}) })
  if (done.status !== 200) return fail(done)
  out(`settled by ${String(done.body.path)}, in force now${holds ? `; ${holds} holds` : ""}`)
  return 0
}

export async function libraryCommand(kind: "rule" | "skill" | "conflict", server: string, argv: string[], out: Out = console.log): Promise<number> {
  return kind === "rule" ? ruleCommand(server, argv, out) : kind === "skill" ? skillCommand(server, argv, out) : conflictCommand(server, argv, out)
}
