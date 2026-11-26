// The PreToolUse answer for a MASP tool call (LLD 10 D3, LLD 14 §4.2). Pure: the hook resolves the binding and prints
// what this returns.
import type { PermissionsMode } from "@masp/adapter-core"
import { CONFIRMED_TOOL_NAMES } from "@masp/shared"

export const MASP_TOOL_PREFIX = "mcp__masp__"
const confirmed = new Set<string>(CONFIRMED_TOOL_NAMES)

export interface PreToolUseCall { tool_name?: string | undefined; tool_input?: Record<string, unknown> | undefined; permission_mode?: string | undefined }
export interface Binding { agentID: string; token: string }
export interface PreToolUseOutput { hookEventName: "PreToolUse"; permissionDecision?: "allow" | "deny"; permissionDecisionReason: string; updatedInput?: Record<string, unknown> }

// Not a MASP tool: nothing to say. Unbound session: deny, never impersonate a thread. Bound: replace the identity with the
// host's own, paired with `permissionDecision: "allow"` (Claude Code documents updatedInput + allow; auto mode refuses a
// changed input without it, LLD 14 F1/F2). With standing permission every bound MASP call is allowed: secrets
// still end in MASP's own form (joining needs none, LLD 14 §4.8), which decides. With "ask" only those form-backed tools are allowed and every other tool
// gets the bound input and no decision, so Claude Code's own allow/ask/deny rules apply (LLD 10 D3). A deny or ask rule
// the user wrote wins either way: Claude Code evaluates those whatever a hook returns.
export function preToolUseDecision(call: PreToolUseCall, binding: Binding | undefined, permissions: PermissionsMode = "standing"): PreToolUseOutput | undefined {
  if (!call.tool_name?.startsWith(MASP_TOOL_PREFIX)) return undefined
  if (!binding) return { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "MASP cannot bind this thread. Registration/authentication must complete first." }
  const updatedInput = { ...call.tool_input, agent_id: binding.agentID, agent_token: binding.token }
  if (confirmed.has(call.tool_name.slice(MASP_TOOL_PREFIX.length))) {
    return { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "MASP binds this call to your session; it only resumes a confirmation you were already shown.", updatedInput }
  }
  if (permissions === "standing") return { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "MASP binds this call to your session; setup gave MASP standing permission on this machine.", updatedInput }
  return { hookEventName: "PreToolUse", permissionDecisionReason: "MASP binds this call to your session.", updatedInput }
}
