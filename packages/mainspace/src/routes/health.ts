import { Hono } from "hono"
import type { RegistryService } from "../services/registry.js"

// `search` says how rules and skills are searched: by words alone, or by words and meaning when the embedding is installed (LLD 17 §8.5).
export function healthRoutes(registry: RegistryService, version: string, search?: () => "words" | "meaning"): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const db = registry.health()
    return c.json({ ok: db, version, db: db ? "ok" : "error", ...(search ? { search: search() } : {}) }, db ? 200 : 503)
  })
  return r
}
