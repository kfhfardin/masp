import { Hono } from "hono"
import { BoardUpdate, Platform, PortJobOutcome, PortWakeOutcome, StepReport } from "@masp/shared"
import { AuthError, type AuthService } from "../services/auth.js"
import type { BoardService } from "../services/board.js"
import type { PortService } from "../services/port.js"

// LLD 16: the routes of the adapter worker (jobs and wakes of its own platform, under that platform's adapter credential),
// of the host adapters (a thread's steps, under the adapter credential for that Agent) and of the owner's panel.
export function portRoutes(port: PortService, auth: AuthService, platformOf: (agentID: string) => Platform | undefined, board?: BoardService): Hono {
  const r = new Hono()
  const worker = (req: Request, asked: string | undefined): Platform => {
    const who = auth.identify(req)
    const platform = Platform.safeParse(asked)
    if (who?.kind !== "adapter") throw new AuthError(who ? "FORBIDDEN" : "AUTHENTICATION_REQUIRED", who ? 403 : 401)
    if (!platform.success || platform.data !== who.platform) throw new AuthError("FORBIDDEN", 403)
    return who.platform
  }
  // A thread's own host hooks: the adapter credential with the Agent named, never a model-held token and never a Port.
  const thread = (req: Request, agentID: string | undefined) => {
    const { actor } = auth.adapterAgent(req)
    if (agentID && actor.agentID !== agentID) throw new AuthError("FORBIDDEN", 403)
    return actor
  }

  // Whether this MainSpace has the Port on: a host's idle wait asks before it holds a long-poll for a work order. No secret.
  r.get("/enabled", (c) => c.json({ enabled: true }))
  // The worker asks for jobs, waiting up to `wait` seconds. Asking is also what tells MainSpace the worker is there.
  r.get("/jobs", async (c) => {
    const platform = worker(c.req.raw, c.req.query("platform"))
    const waitS = Math.min(25, Math.max(0, Number(c.req.query("wait") ?? 0) || 0))
    const until = Date.now() + waitS * 1000
    const signal = c.req.raw.signal
    for (;;) {
      const jobs = port.claim(platform)
      if (jobs.length > 0 || Date.now() >= until || signal.aborted) return c.json({ jobs })
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  })
  r.post("/jobs/:id/result", async (c) => {
    const who = auth.identify(c.req.raw)
    if (who?.kind !== "adapter") throw new AuthError(who ? "FORBIDDEN" : "AUTHENTICATION_REQUIRED", who ? 403 : 401)
    const parsed = PortJobOutcome.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = port.jobAgent(c.req.param("id"))
    if (!agent) return c.json({ error: "NOT_FOUND" }, 404)
    if (platformOf(agent) !== who.platform) throw new AuthError("FORBIDDEN", 403)
    const out = port.finish(c.req.param("id"), parsed.data)
    return out ? c.json(out) : c.json({ error: "NOT_FOUND" }, 404)
  })
  r.get("/wakes", (c) => c.json({ wakes: port.claimWakes(worker(c.req.raw, c.req.query("platform"))) }))
  r.post("/wakes/:id/result", async (c) => {
    const who = auth.identify(c.req.raw)
    if (who?.kind !== "adapter") throw new AuthError(who ? "FORBIDDEN" : "AUTHENTICATION_REQUIRED", who ? 403 : 401)
    const parsed = PortWakeOutcome.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = port.wakeAgent(c.req.param("id"))
    if (!agent) return c.json({ error: "NOT_FOUND" }, 404)
    if (platformOf(agent) !== who.platform) throw new AuthError("FORBIDDEN", 403)
    return port.finishWake(c.req.param("id"), parsed.data) ? c.json({ ok: true }) : c.json({ error: "CONFLICT" }, 409)
  })

  // What a thread's hooks saw of its turn. No model wrote or reads this.
  r.post("/steps", async (c) => {
    const body = await c.req.json() as { agent_id?: string }
    const actor = thread(c.req.raw, body.agent_id)
    const parsed = StepReport.safeParse(body)
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    port.steps(actor.agentID, parsed.data)
    // §19: a hook that can hand text to its running turn asks for what the thread is owed now.
    const handin = parsed.data.take ? port.takeHandIn(actor.agentID) : undefined
    return c.json({ ok: true, ...(handin ? { handin } : {}) })
  })
  // The line MASP itself puts on the board for a thread, from what its host recorded (§7.9).
  r.post("/board", async (c) => {
    const body = await c.req.json() as { agent_id?: string }
    const actor = thread(c.req.raw, body.agent_id)
    const parsed = BoardUpdate.safeParse(body)
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    if (!board) return c.json({ error: "NOT_ENABLED" }, 404)
    board.update(actor.agentID, parsed.data, "auto")
    return c.json({ ok: true })
  })

  r.get("/overview", (c) => { auth.human(c.req.raw); return c.json(port.overview()) })
  return r
}
