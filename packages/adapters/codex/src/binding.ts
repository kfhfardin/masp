import { callerThread, hostID } from "./identity.js"
import { clientFor, enrollment, threadStore } from "./state.js"
import { metadata } from "./discovery.js"
import { CodexEnrollment } from "@masp/adapter-core"

export async function bindCall(meta: unknown, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = callerThread(meta)
  const store = enrollment()
  const record = await threadStore(store, id).getAgent(hostID(store.id, id))
  if (!record) throw new Error("CODEX_THREAD_UNKNOWN")
  const token = await clientFor(store).sessionToken(record.agentID)
  if (!token) throw new Error("AUTH_REQUIRED")
  const { agent_id: _id, agent_token: _token, ...args } = input
  return { ...args, agent_id: record.agentID, agent_token: token }
}

export async function inspectStore(value: unknown): Promise<Record<string, unknown>> {
  const store = CodexEnrollment.parse(value)
  try {
    return await metadata(store, async call => {
      const result = await call("hooks/list", { cwds: [store.home] }) as { data: { hooks: { command?: string; enabled: boolean; trustStatus: string }[]; errors: unknown[] }[] }
      const hooks = result.data.flatMap(entry => entry.hooks).filter(h => h.command?.includes("codex-hook"))
      return { store: store.id, lifecycle: hooks.length >= 7 && hooks.every(h => h.enabled && h.trustStatus === "trusted") ? "trusted" : "awaiting_hook_trust", nativeAcceptance: "requires_human_verification" }
    })
  } catch { return { store: store.id, lifecycle: "metadata_unavailable", nativeAcceptance: "requires_human_verification" } }
}
