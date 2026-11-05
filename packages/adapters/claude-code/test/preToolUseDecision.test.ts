import { describe, expect, it } from "vitest"
import { CONFIRMED_TOOL_NAMES, DISCOVERY_TOOL_NAMES, SUBSPACE_TOOL_NAMES } from "@masp/shared"
import { preToolUseDecision } from "../src/pretooluse.js"

const binding = { agentID: "agt_a", token: "tok" }
const call = (name: string, permission_mode?: string) => ({ tool_name: "mcp__masp__" + name, tool_input: { subspace_id: "sub_1", text: "hello" }, permission_mode })
// The tools that run with no MASP form of their own; the host's rules must stay in force for them.
const free = ["masp_subspace_say", "masp_field_set", "masp_subspace_read", "masp_subspaces", "masp_describe", "masp_ack", "masp_agents", "masp_inbox", "masp_whoami"]

describe("preToolUseDecision", () => {
  it("answers the matrix of binding, tool and permission mode", () => {
    for (const mode of ["default", "acceptEdits", "plan", "bypassPermissions", "auto", undefined]) {
      for (const name of CONFIRMED_TOOL_NAMES) {
        const out = preToolUseDecision(call(name, mode), binding)!
        expect(out.permissionDecision, `${name} ${mode}`).toBe("allow")
        expect(out.updatedInput).toEqual({ subspace_id: "sub_1", text: "hello", agent_id: "agt_a", agent_token: "tok" })
        expect(out.permissionDecisionReason).toContain("asks you separately")
        expect(preToolUseDecision(call(name, mode), undefined)).toMatchObject({ permissionDecision: "deny" })
        expect(preToolUseDecision(call(name, mode), undefined)).not.toHaveProperty("updatedInput")
      }
      for (const name of free) {
        const out = preToolUseDecision(call(name, mode), binding)!
        expect(out, `${name} ${mode}`).not.toHaveProperty("permissionDecision")
        expect(out.updatedInput).toEqual({ subspace_id: "sub_1", text: "hello", agent_id: "agt_a", agent_token: "tok" })
        expect(out.permissionDecisionReason).not.toContain("asks you")
        expect(preToolUseDecision(call(name, mode), undefined)).toMatchObject({ permissionDecision: "deny" })
      }
    }
    // a model-supplied identity in the input is replaced, never kept
    expect(preToolUseDecision({ tool_name: "mcp__masp__masp_subspace_say", tool_input: { agent_id: "agt_x", agent_token: "stolen" } }, binding)!.updatedInput).toEqual({ agent_id: "agt_a", agent_token: "tok" })
    // other tools are not MASP's business
    expect(preToolUseDecision({ tool_name: "Bash", tool_input: {} }, binding)).toBeUndefined()
    expect(preToolUseDecision({ tool_name: "mcp__other__masp_subspace_say", tool_input: {} }, undefined)).toBeUndefined()
    expect(preToolUseDecision({}, binding)).toBeUndefined()
  })
  it("keeps the allowlist in step with the tool catalog: every name is a real tool, every form-backed tool is listed, no free-write tool is", () => {
    const all = new Set<string>([...DISCOVERY_TOOL_NAMES, ...SUBSPACE_TOOL_NAMES, "masp_approval_status"])
    for (const name of CONFIRMED_TOOL_NAMES) expect(all.has(name), name).toBe(true)
    // the SubSpace commands ApprovalService always hands to prepare(): everything that is not say, field_set, read or the listing
    const formBacked = SUBSPACE_TOOL_NAMES.filter(name => !["masp_subspace_say", "masp_field_set", "masp_subspace_read", "masp_subspaces"].includes(name))
    for (const name of [...formBacked, "masp_approval_status"]) expect(CONFIRMED_TOOL_NAMES.includes(name as never), name).toBe(true)
    for (const name of [...free, ...DISCOVERY_TOOL_NAMES]) expect(CONFIRMED_TOOL_NAMES.includes(name as never), name).toBe(false)
    expect(new Set(CONFIRMED_TOOL_NAMES).size).toBe(CONFIRMED_TOOL_NAMES.length)
  })
})
