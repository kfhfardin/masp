import { z } from "zod"

export const DEFAULT_SERVER = "http://127.0.0.1:8787"

const Schema = z
  .object({
    server: z.string().url().default(DEFAULT_SERVER),
    requestTimeoutMs: z.number().int().min(100).max(60_000).default(5_000),
  })
  .strict()

export type PluginOptions = z.infer<typeof Schema>

export function parseOptions(raw: unknown, warn: (msg: string) => void): PluginOptions {
  const result = Schema.safeParse(raw ?? {})
  if (result.success) return { ...result.data, server: result.data.server.replace(/\/+$/, "") }
  warn(`invalid plugin options, using defaults: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`)
  return Schema.parse({})
}
