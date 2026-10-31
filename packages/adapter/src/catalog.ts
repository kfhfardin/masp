import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"

export const Platform = z.enum(["opencode", "claude-code", "codex"])
export type Platform = z.infer<typeof Platform>
const Entry = z.object({ minimum: z.string(), maximumMajor: z.number(), tested: z.array(z.string()), files: z.record(z.string()) })
export const Catalog = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/), wire: z.literal("masp-schema-5"), serverVersion: z.string(), files: z.record(z.string()), serverFiles: z.record(z.string()), hosts: z.object({ opencode: Entry, "claude-code": Entry, codex: Entry }) })
export type Catalog = z.infer<typeof Catalog>
export const dist = dirname(fileURLToPath(import.meta.url))
export function loadCatalog(): Catalog {
  const catalog = Catalog.parse(JSON.parse(readFileSync(join(dist, "catalog.json"), "utf8")))
  if (catalog.serverVersion !== catalog.version) throw new Error("Unpaired release catalog")
  return catalog
}
