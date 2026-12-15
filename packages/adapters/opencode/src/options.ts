import { DEFAULT_SERVER } from "@masp/shared"
import { z } from "zod"
import { ROSTER_LINES } from "@masp/adapter-core"

export { DEFAULT_SERVER }

const Schema = z
  .object({
    server: z.string().url().default(DEFAULT_SERVER),
    dataDir: z.string().min(1).optional(),
    requestTimeoutMs: z.number().int().min(100).max(60_000).default(5_000),
    // Box 2: the active table in every primary request's system prompt, and the live work line.
    roster: z
      .object({
        enabled: z.boolean().default(true),
        refreshMs: z.number().int().min(1_000).max(600_000).default(30_000),
        // Existing configurations up to 200 still parse; renderContext shows at most ROSTER_LINES_MAX on every host.
        maxLines: z.number().int().min(1).max(200).default(ROSTER_LINES),
        // Retired (LLD 09 §16): accepted so existing configuration still parses; prompts are never shared.
        shareWork: z.boolean().default(false),
      })
      .strict()
      .default({}),
    // Box 2: masp_whoami / masp_agents / masp_describe as in-process tools (Box 6 adds masp_inbox / masp_ack).
    tools: z.object({ enabled: z.boolean().default(true) }).strict().default({}),
    // Box 6 Part 1: deliver dispatches to this plugin's sessions through session.synthetic.
    // LLD 12 §9.3: room messages that would start a turn wait this long from the first, so a burst is one turn.
    dispatch: z.object({ enabled: z.boolean().default(true), pollWaitS: z.number().int().min(1).max(60).default(25), coalesceMs: z.number().int().min(0).max(60_000).default(15_000) }).strict().default({}),
    // LLD 11: the tokens of each model step, from OpenCode's own events, reported to MainSpace for the owner.
    usage: z.object({ enabled: z.boolean().default(true) }).strict().default({}),
  })
  .strict()

export type PluginOptions = z.infer<typeof Schema>

export function parseOptions(raw: unknown, warn: (msg: string) => void): PluginOptions {
  const result = Schema.safeParse(raw ?? {})
  if (result.success) return { ...result.data, server: result.data.server.replace(/\/+$/, "") }
  warn(`invalid plugin options, using defaults: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`)
  return Schema.parse({})
}
