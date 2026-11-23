import { describe, expect, it } from "vitest"
import { CONFIRMED_TOOL_NAMES, DISCOVERY_TOOL_NAMES, SUBSPACE_TOOL_NAMES } from "@masp/shared"
import { preToolUseDecision } from "../src/pretooluse.js"

const binding = { agentID: "agt_a", token: "tok" }
const bound = { subspace_id: "sub_1", text: "hello", agent_id: "agt_a", agent_token: "tok" }
const call = (name: string, permission_mode?: string) => ({ tool_name: "mcp__masp__" + name, tool_input: { subspace_id: "sub_1", text: "hello" }, permission_mode })
const all = [...DISCOVERY_TOOL_NAMES, ...SUBSPACE_TOOL_NAMES, "masp_approval_status"]
// The tools that run with no MASP form of their own (LLD 14 §3, the Free class).
const free = all.filter(name => !CONFIRMED_TOOL_NAMES.includes(name as never))

describe("preToolUseDecision", () => {
  it("answers the matrix of binding, tool, permission mode and the standing setting", () => {
    for (const mode of ["default", "acceptEdits", "plan", "bypassPermissions", "auto", "dontAsk", undefined]) {
      for (const name of all) {
        for (const permissions of ["standing", "ask"] as const) {
          expect(preToolUseDecision(call(name, mode), undefined, permissions)).toMatchObject({ permissionDecision: "deny" })
          expect(preToolUseDecision(call(name, mode), undefined, permissions)).not.toHaveProperty("updatedInput")
          const out = preToolUseDecision(call(name, mode), binding, permissions)!
          expect(out.updatedInput, `${name} ${mode} ${permissions}`).toEqual(bound)
        }
        // standing (the default): every bound call is allowed, the changed input paired with allow (LLD 14 F1/F2)
        expect(preToolUseDecision(call(name, mode), binding)!.permissionDecision, `${name} ${mode}`).toBe("allow")
      }
      for (const name of CONFIRMED_TOOL_NAMES) {
        const out = preToolUseDecision(call(name, mode), binding, "ask")!
        expect(out.permissionDecision).toBe("allow")
        expect(out.permissionDecisionReason).toContain("asks you separately")
      }
      // ask: a tool with no MASP form gets no decision, so the host's own rules apply (LLD 10 D3)
      for (const name of free) expect(preToolUseDecision(call(name, mode), binding, "ask"), `${name} ${mode}`).not.toHaveProperty("permissionDecision")
    }
    // a model-supplied identity in the input is replaced, never kept
    expect(preToolUseDecision({ tool_name: "mcp__masp__masp_subspace_say", tool_input: { agent_id: "agt_x", agent_token: "stolen" } }, binding)!.updatedInput).toEqual({ agent_id: "agt_a", agent_token: "tok" })
    // other tools are not MASP's business
    expect(preToolUseDecision({ tool_name: "Bash", tool_input: {} }, binding)).toBeUndefined()
    expect(preToolUseDecision({ tool_name: "mcp__other__masp_subspace_say", tool_input: {} }, undefined)).toBeUndefined()
    expect(preToolUseDecision({}, binding)).toBeUndefined()
  })
  it("keeps the confirmed list in step with the contract: joining and secrets, and nothing else", () => {
    expect([...CONFIRMED_TOOL_NAMES].sort()).toEqual(["masp_approval_status", "masp_secret_put", "masp_secret_take", "masp_subspace_accept"])
    for (const name of CONFIRMED_TOOL_NAMES) expect(all.includes(name), name).toBe(true)
    expect(free).toHaveLength(18)
  })
})
