import { z } from "zod"
import { CODEX_LATEST_TESTED, RegisterRequest, codexAccepted } from "@masp/shared"
import { handleFor } from "@masp/adapter-core"

// The newest verified engine, for fixtures and messages. What is accepted is any engine from the floor in HOST_SUPPORT on,
// up to its ceiling (the major of the newest tested engine); a newer major is refused as CODEX_VERSION_UNSUPPORTED.
export const VERSION = CODEX_LATEST_TESTED
export const SupportedVersion = z.string().refine((version) => codexAccepted(version), "CODEX_VERSION_UNSUPPORTED")
export const NativeID = z.string().uuid()
export const Hook = z.object({
  hook_event_name: z.string(), session_id: NativeID, cwd: z.string().min(1),
  agent_id: NativeID.optional(), model: z.string().optional(), prompt: z.string().optional(),
  source: z.string().optional(), stop_hook_active: z.boolean().optional(),
})
export type Hook = z.infer<typeof Hook>
export const Thread = z.object({
  id: NativeID, sessionId: NativeID, parentThreadId: NativeID.nullable().optional(),
  forkedFromId: NativeID.nullable().optional(), cwd: z.string().min(1),
  cliVersion: z.string(), createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
  model: z.string().nullable().optional(), modelProvider: z.string(), name: z.string().nullable().optional(), source: z.unknown(),
}).transform((thread, ctx) => {
  const source = z.object({ subAgent: z.object({ thread_spawn: z.object({ parent_thread_id: NativeID }) }) }).safeParse(thread.source)
  if (!source.success) return thread
  const parent = source.data.subAgent.thread_spawn.parent_thread_id
  if (thread.parentThreadId && thread.parentThreadId !== parent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Conflicting native parent IDs" })
  return { ...thread, parentThreadId: parent }
})
export type Thread = z.infer<typeof Thread>
export const hostID = (store: string, native: string): string => `cx:${NativeID.parse(store)}:${NativeID.parse(native)}`

export function normalizeThread(store: string, value: unknown, origin: "live" | "backfill" = "backfill"): RegisterRequest {
  const thread = Thread.parse(value)
  if (thread.source && typeof thread.source === "object" && "subAgent" in thread.source && !thread.parentThreadId) throw new Error("CODEX_PARENT_UNKNOWN")
  return RegisterRequest.parse({
    platform: "codex", host_session_id: hostID(store, thread.id),
    handle: handleFor("codex", hostID(store, thread.id)), idempotency_key: hostID(store, thread.id),
    ...(thread.parentThreadId ? { host_parent_session_id: hostID(store, thread.parentThreadId) } : {}),
    directory: thread.cwd, title: thread.name?.slice(0, 256),
    host_version: thread.cliVersion, host_created_at: thread.createdAt * 1000, host_updated_at: thread.updatedAt * 1000,
    ...(thread.model ? { model: { providerID: thread.modelProvider, id: thread.model } } : {}), origin,
  })
}

export function callerThread(meta: unknown): string {
  const parsed = z.object({
    threadId: NativeID, callId: z.string().min(1),
    "x-codex-turn-metadata": z.object({ thread_id: NativeID, turn_id: z.string().min(1), codex_version: SupportedVersion }),
  }).safeParse(meta)
  if (!parsed.success || parsed.data.threadId !== parsed.data["x-codex-turn-metadata"].thread_id) throw new Error("CODEX_IDENTITY_UNSUPPORTED")
  return parsed.data.threadId
}
