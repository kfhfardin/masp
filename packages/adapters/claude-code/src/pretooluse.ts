// The PreToolUse answer for a MASP tool call (LLD 10 D3, security round 2 R2-1). Pure: the hook resolves the binding and
// prints what this returns.
import { CONFIRMED_TOOL_NAMES } from "@masp/shared"

export const MASP_TOOL_PREFIX = "mcp__masp__"
const confirmed = new Set<string>(CONFIRMED_TOOL_NAMES)

export interface PreToolUseCall { tool_name?: string | undefined; tool_input?: Record<string, unknown> | undefined; permission_mode?: string | undefined }
export interface Binding { agentID: string; token: string }
export interface PreToolUseOutput { hookEventName: "PreToolUse"; permissionDecision?: "allow" | "deny"; permissionDecisionReason: string; updatedInput?: Record<string, unknown> }

// Not a MASP tool: nothing to say. Unbound session: deny, never impersonate a thread. Bound: replace the identity
// with the host's own. `permissionDecision: "allow"` is added only for a tool whose MainSpace command always ends in
// MASP's native confirmation form, so that Claude Code's auto mode does not refuse the changed input before the form can
// appear; the form, not this answer, decides. A tool with no MASP form (say, field_set, describe, ack, the reads) gets
// the bound input and no decision, whatever the permission mode, so Claude Code's own allow/ask/deny rules apply to it.
export function preToolUseDecision(call: PreToolUseCall, binding: Binding | undefined): PreToolUseOutput | undefined {
  if (!call.tool_name?.startsWith(MASP_TOOL_PREFIX)) return undefined
  if (!binding) return { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "MASP cannot bind this thread. Registration/authentication must complete first." }
  const updatedInput = { ...call.tool_input, agent_id: binding.agentID, agent_token: binding.token }
  if (confirmed.has(call.tool_name.slice(MASP_TOOL_PREFIX.length))) {
    return { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "MASP binds this call to your session; MASP asks you separately before anything is joined, granted or shared.", updatedInput }
  }
  return { hookEventName: "PreToolUse", permissionDecisionReason: "MASP binds this call to your session.", updatedInput }
}
