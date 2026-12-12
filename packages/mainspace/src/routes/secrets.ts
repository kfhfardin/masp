import { Hono } from "hono"
import type { GlobalSecretService } from "../services/globalSecrets.js"

// LLD 15 §9.3: the owner's view of the global secrets. Names, short hash ids, who put each and who took it; never a value.
// The owner retires one in one step. Owner only (server.ts); no route takes a value or returns one.
export function secretsRoutes(globals: GlobalSecretService): Hono {
  const r = new Hono()
  r.get("/", (c) => c.json(globals.list()))
  r.post("/:name/retire", (c) => {
    const outcome = globals.retire(c.req.param("name"))
    return outcome === "ok" ? c.json({ ok: true }) : c.json({ error: outcome }, 404)
  })
  return r
}
