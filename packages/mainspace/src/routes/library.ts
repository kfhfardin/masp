import { Hono, type Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { CatalogueManifest, CatalogueUpload, CheckTextsRequest, ENTRY_PATH, spaceOf, type Platform } from "@masp/shared"
import { AuthError, type AuthService } from "../services/auth.js"
import { LibraryError, type Finder, type LibraryService } from "../services/library.js"
import type { LibraryCheck } from "../services/libraryCheck.js"

// LLD 17 §13: the registry of rules and skills over HTTP. An Agent's adapter tells MainSpace what its host can read
// (the start manifest and what MainSpace then asks for), holds the keys of its Agent's set for the check, and fetches a
// text only at a match. Everything else is the owner's: the list, and the controls of §9.4. No route returns another
// space's entry to an Agent, and no route lets an Agent put a rule in force.

const STATUS: Record<LibraryError["code"], ContentfulStatusCode> = { NOT_FOUND: 404, INVALID_PATH: 400, NOTHING_TO_CONFIRM: 409, RETIRED: 409, WAITING: 409 }

export function libraryRoutes(library: LibraryService, check: LibraryCheck, auth: AuthService, agentOf: (id: string) => { directory: string; platform: Platform } | undefined): Hono {
  const r = new Hono()
  // The Agent its own host's adapter is bound to: its host, its space, and itself as the author of what it wrote.
  const finderOf = (c: Context): Finder => {
    const bound = auth.adapterAgent(c.req.raw)
    const agent = agentOf(bound.actor.agentID)
    if (!agent || agent.platform !== bound.platform) throw new AuthError("FORBIDDEN", 403)
    return { agent_id: bound.actor.agentID, platform: bound.platform, space_key: spaceOf(agent.directory).key }
  }
  const owner = (c: Context) => auth.identify(c.req.raw)?.kind === "human"
  const guarded = (c: Context, run: () => unknown) => {
    try { const out = run() as { error?: string }; return c.json(out, out.error === "REFUSED" ? 400 : 200) }
    catch (e) {
      if (e instanceof LibraryError) return c.json({ error: e.code, hint: e.message }, STATUS[e.code])
      throw e
    }
  }
  const body = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const text = (v: unknown, max = 400) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined)

  // §9.1: the start manifest, answered with the entries MainSpace does not hold in that text.
  r.post("/catalogue/manifest", async (c) => {
    const finder = finderOf(c)
    const parsed = CatalogueManifest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    if (parsed.data.fresh) check.started(finder.agent_id)
    return c.json({ wanted: library.wanted(finder, parsed.data.entries) })
  })

  // What MainSpace asked for. Each entry is its own transaction: all of it, or none of it (§9.5).
  r.post("/catalogue/upload", async (c) => {
    const finder = finderOf(c)
    const parsed = CatalogueUpload.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const entries = parsed.data.entries.map((e) => ({ kind: e.kind, scope: e.scope, key: e.key, sha256: e.sha256, text: e.text, sources: e.sources, ...(e.files ? { files: e.files.map((f) => ({ path: f.path, text: f.text })) } : {}), ...(e.written ? { written: true } : {}) }))
    if (entries.some((e) => e.kind === "rule" && !ENTRY_PATH.test(e.key))) return c.json({ error: "VALIDATION", issues: [{ path: ["entries", "key"] }] }, 400)
    return guarded(c, () => ({ results: library.catalogue(finder, entries, check.servedTo(finder.agent_id)) }))
  })

  // §10: the keys of an Agent's set, with their paths and no text, and the stamp that says whether they changed. The
  // owner gets the list of every entry instead.
  const keys = (part: "rules" | "sections") => (c: Context) => {
    if (owner(c)) return c.json(part === "rules" ? { rules: library.overview().rules } : { skills: library.overview().skills })
    const table = library.keyTable(finderOf(c).space_key)
    const etag = `"${table.version}"`
    c.header("ETag", etag)
    c.header("Cache-Control", "no-cache")
    if (c.req.header("if-none-match") === etag) return c.body(null, 304)
    // The rules come with the open conflicts between them; the sections with each skill's name and place.
    return c.json({ version: table.version, [part]: table[part], ...(part === "sections" ? { skills: table.skills ?? [] } : { conflicts: table.conflicts ?? [] }) })
  }
  r.get("/rules", keys("rules"))
  r.get("/skills", keys("sections"))

  // The texts a match named, fetched at that moment; asking is the delivery.
  r.post("/rules/texts", async (c) => {
    const finder = finderOf(c)
    const parsed = CheckTextsRequest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    return c.json(check.deliver(finder.agent_id, finder.space_key, parsed.data))
  })

  // ---- The owner (guard in server.ts). ----
  r.post("/rules", async (c) => {
    const b = await body(c)
    const scope = b.scope === "space" || b.scope === "all" ? b.scope : undefined
    const path = text(b.path, 200), file = text(b.text, 4_000), space = text(b.space_key, 1024)
    if (!scope || !path || !file || (scope === "space" && !space)) return c.json({ error: "VALIDATION", issues: [{ path: ["scope", "space_key", "path", "text"] }] }, 400)
    return guarded(c, () => {
      const out = library.addRule({ scope, ...(scope === "space" ? { space_key: space! } : {}), path, text: file })
      return out.outcome === "refused" ? { error: "REFUSED", hint: out.reason } : out
    })
  })
  // The owner's word, or the user's yes carried by the Agent that asked (D13): the record says who carried it.
  r.post("/rules/:id/confirm", async (c) => {
    const b = await body(c)
    const carried = text(b.carried_by, 100), revision = text(b.revision, 100)
    return guarded(c, () => {
      const row = library.confirmRule(c.req.param("id"), { ...(carried ? { carried_by: carried } : {}), ...(revision ? { revision_id: revision } : {}) })
      return { ok: true, revision: row.id, carried_by: row.carried_by }
    })
  })
  r.post("/rules/:id/block", (c) => guarded(c, () => ({ ok: true, state: library.setRuleState(c.req.param("id"), "blocked").state })))
  r.post("/rules/:id/unblock", (c) => guarded(c, () => ({ ok: true, state: library.setRuleState(c.req.param("id"), "active").state })))
  r.post("/rules/:id/retire", (c) => guarded(c, () => ({ ok: true, state: library.setRuleState(c.req.param("id"), "retired").state })))

  // §7.8: what the agents reported about the skills they were given: per skill, and the newest reports with their reasons.
  r.get("/skills/audit", (c) => {
    const since = Number(c.req.query("since")), limit = Number(c.req.query("limit"))
    return c.json(check.auditView({ skill_path: c.req.query("skill") || undefined, agent_id: c.req.query("agent")?.replace(/^@/, "") || undefined, since: Number.isFinite(since) && since > 0 ? since : undefined, limit: Number.isFinite(limit) && limit > 0 ? limit : undefined }))
  })
  r.get("/skills/:id", (c) => guarded(c, () => ({ revisions: library.revisionsOf(c.req.param("id")), sources: library.sourcesOf(c.req.param("id")) })))
  r.post("/skills/:id/block", (c) => guarded(c, () => ({ ok: true, state: library.setSkillState(c.req.param("id"), "blocked").state })))
  r.post("/skills/:id/unblock", (c) => guarded(c, () => ({ ok: true, state: library.setSkillState(c.req.param("id"), "active").state })))
  r.post("/skills/:id/retire", (c) => guarded(c, () => ({ ok: true, state: library.setSkillState(c.req.param("id"), "retired").state })))
  r.post("/skills/:id/revert", async (c) => {
    const revision = text((await body(c)).revision, 100)
    if (!revision) return c.json({ error: "VALIDATION", issues: [{ path: ["revision"] }] }, 400)
    return guarded(c, () => ({ ok: true, revision: library.revertSkill(c.req.param("id"), revision).id }))
  })
  // Only for a change that loosens a skill (§7.7).
  r.post("/skills/:id/confirm", async (c) => {
    const b = await body(c)
    const carried = text(b.carried_by, 100), revision = text(b.revision, 100)
    return guarded(c, () => {
      const row = library.confirmSkill(c.req.param("id"), { ...(carried ? { carried_by: carried } : {}), ...(revision ? { revision_id: revision } : {}) })
      return { ok: true, revision: row.id, state: row.state }
    })
  })

  // How complete the check is: per Agent, the checks its hooks ran, those that found something, ran late or could not run.
  r.get("/rules/checks", (c) => c.json({ agents: check.checks() }))

  r.get("/conflicts", (c) => c.json({ conflicts: library.conflictsView() }))
  // The owner settles a conflict between two rules before any Agent asks: the answer becomes a settlement rule.
  r.post("/conflicts/:id/settle", async (c) => {
    const b = await body(c)
    const answer = text(b.text, 600), holds = text(b.holds, 210)
    if (!answer || (b.holds !== undefined && !holds)) return c.json({ error: "VALIDATION", issues: [{ path: ["text", "holds"] }] }, 400)
    return guarded(c, () => ({ ok: true, ...library.settleConflict(c.req.param("id"), { text: answer, ...(holds ? { holds } : {}) }) }))
  })

  return r
}
