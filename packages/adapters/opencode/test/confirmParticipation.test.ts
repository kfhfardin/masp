import { expect, it, vi } from "vitest"
import type { MainSpaceClient } from "@masp/adapter-core"
import { confirmParticipation } from "../src/consent.js"
import type { PluginHost } from "../src/types.js"

it("asks in the calling thread before reporting approval, leaves unsupported hosts pending, and propagates denial", async () => {
  const order: string[] = []
  const output = { status: "approval_required", approval_id: "apr_test" }
  const client = { approval: vi.fn(async (_agent, _id, preview, decision) => {
    order.push(preview ? "preview" : decision ?? "result")
    return preview ? { status: "pending", action: "masp_subspace_accept", prompt: 'Allow this agent to join "Review"?' } : { status: "executed", result: { joined: true } }
  }) } as unknown as MainSpaceClient
  const host = { permission: { hook: vi.fn(), assert: vi.fn(async (input) => { expect(input.sessionID).toBe("ses_child"); expect(input.save).toEqual([]); expect(input.resources).toEqual(['Allow this agent to join "Review"?']); order.push("native-user-prompt") }) } } as unknown as PluginHost
  expect(await confirmParticipation(host, client, "ses_child", "agt_child", output)).toEqual({ joined: true })
  expect(order).toEqual(["preview", "native-user-prompt", "approve_once"])
  expect(await confirmParticipation({} as PluginHost, client, "ses_other", "agt_other", output)).toBe(output)
  const rejected = new Error("user denied")
  const denying = { permission: { hook: vi.fn(), assert: async () => { throw rejected } } } as unknown as PluginHost
  await expect(confirmParticipation(denying, client, "ses_child", "agt_child", output)).rejects.toBe(rejected)
  expect(order.at(-1)).toBe("deny")
})
