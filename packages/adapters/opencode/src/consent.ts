import type { MainSpaceClient } from "@masp/adapter-core"
import type { PluginHost } from "./types.js"

// Called inside the requesting thread's tool execution. A dedicated action is forced to ask by
// the evaluate hook; saved wildcard tool grants must not authorize joining another room.
export async function confirmParticipation(host: PluginHost, client: MainSpaceClient, sessionID: string, agentID: string, output: unknown): Promise<unknown> {
  if (!output || typeof output !== "object" || !("approval_id" in output) || !("status" in output) || output.status !== "approval_required") return output
  if (typeof host.permission?.assert !== "function" || typeof host.permission.hook !== "function") return output
  const id = String(output.approval_id)
  const preview = await client.approval(agentID, id, true)
  if (preview.error) return preview
  if (preview.status !== "pending") return client.approval(agentID, id)
  if (typeof preview.prompt !== "string") return output
  try {
    await host.permission.assert({ sessionID, action: "masp.consent", resources: [preview.prompt], save: [], metadata: {
      maspApprovalID: id, title: "MASP — permission for this thread", action: preview.action,
      message: preview.prompt,
    } })
  } catch (error) {
    await client.approval(agentID, id, false, "deny").catch(() => {})
    throw error
  }
  const decided = await client.approval(agentID, id, false, "approve_once")
  if (decided.status !== "executed") return decided
  return decided.result
}
