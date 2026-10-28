import { Hono } from "hono"
import type { RegistryService } from "../services/registry.js"

export function healthRoutes(registry: RegistryService, version: string): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const db = registry.health()
    return c.json({ ok: db, version, db: db ? "ok" : "error" }, db ? 200 : 503)
  })
  return r
}
