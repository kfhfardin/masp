import { Hono } from "hono"
import type { RegistryService } from "../services/registry.js"

export function principalRoutes(registry: RegistryService): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const p = registry.principal()
    return p ? c.json(p) : c.json({ error: "NOT_FOUND" }, 404)
  })
  return r
}
