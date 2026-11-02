import type { MainSpaceClient } from "@masp/adapter-core"
import type { PluginHost } from "./types.js"

const accepting = new WeakMap<PluginHost, Map<string, Promise<unknown>>>()

// Tool calls and received invitations share the same native ask. Only acceptance is coalesced:
// secret results must still travel through their once-only collection path.
export async function confirmParticipation(host: PluginHost, client: MainSpaceClient, sessionID: string, agentID: string, output: unknown, signal?: AbortSignal): Promise<unknown> {
  if (!output || typeof output !== "object" || !("approval_id" in output) || !("status" in output) || output.status !== "approval_required") return output
  if (typeof host.permission?.assert !== "function" || typeof host.permission.hook !== "function") return output
  if (signal?.aborted) return output
  const id = String(output.approval_id)
  if (!("action" in output) || output.action !== "masp_subspace_accept") return ask(host, client, sessionID, agentID, id, output, signal)
  let pending = accepting.get(host)
  if (!pending) { pending = new Map(); accepting.set(host, pending) }
  const key = JSON.stringify([sessionID, agentID, id])
  const existing = pending.get(key)
  if (existing) return existing
  const request = ask(host, client, sessionID, agentID, id, output, signal)
  pending.set(key, request)
  try { return await request }
  finally { pending.delete(key) }
}

async function ask(host: PluginHost, client: MainSpaceClient, sessionID: string, agentID: string, id: string, output: unknown, signal?: AbortSignal): Promise<unknown> {
  const preview = await client.approval(agentID, id, true)
  if (signal?.aborted) return output
  if (preview.error) return preview
  if (preview.status !== "pending") return client.approval(agentID, id)
  if (typeof preview.prompt !== "string") return output
  try {
    await host.permission!.assert({ sessionID, action: "masp.consent", resources: [preview.prompt], save: [], metadata: {
      maspApprovalID: id, title: "MASP — permission for this thread", action: preview.action,
      message: preview.prompt,
    } })
  } catch (error) {
    if (!signal?.aborted) await client.approval(agentID, id, false, "deny").catch(() => {})
    throw error
  }
  if (signal?.aborted) return output
  const decided = await client.approval(agentID, id, false, "approve_once")
  if (decided.status !== "executed") return decided
  return decided.result
}
