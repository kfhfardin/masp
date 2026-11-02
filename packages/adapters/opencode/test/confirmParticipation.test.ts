import { expect, it, vi } from "vitest"
import type { MainSpaceClient } from "@masp/adapter-core"
import { confirmParticipation } from "../src/consent.js"
import type { PluginHost } from "../src/types.js"

it("asks in the calling thread before reporting approval, leaves unsupported hosts pending, and propagates denial", async () => {
  const order: string[] = []
  const output = { status: "approval_required", approval_id: "apr_test", action: "masp_subspace_accept" }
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

it("coalesces automatic and explicit acceptance before preview resolves, but keeps child decisions independent", async () => {
  let preview!: () => void, allow!: () => void
  const previewGate = new Promise<void>(resolve => { preview = resolve })
  const decision = new Promise<void>(resolve => { allow = resolve })
  const client = { approval: vi.fn(async (_agent, _id, isPreview, answer) => {
    if (isPreview) { await previewGate; return { status: "pending", prompt: "Join review?", action: "masp_subspace_accept" } }
    return { status: "executed", result: { joined: answer === "approve_once" } }
  }) } as unknown as MainSpaceClient
  const assert = vi.fn((_input: Parameters<NonNullable<PluginHost["permission"]>["assert"]>[0]) => decision)
  const host = { permission: { hook: vi.fn(), assert } } as unknown as PluginHost
  const output = { status: "approval_required", approval_id: "apr_same", action: "masp_subspace_accept" }
  const automatic = confirmParticipation(host, client, "ses_parent", "agt_parent", output)
  const explicit = confirmParticipation(host, client, "ses_parent", "agt_parent", output)
  const child = confirmParticipation(host, client, "ses_child", "agt_child", { ...output, approval_id: "apr_child" })
  expect(client.approval).toHaveBeenCalledTimes(2)
  preview()
  await vi.waitFor(() => expect(assert).toHaveBeenCalledTimes(2))
  expect(assert.mock.calls.map(([input]) => input.sessionID).sort()).toEqual(["ses_child", "ses_parent"])
  expect(client.approval).toHaveBeenCalledTimes(2)
  allow()
  expect(await Promise.all([automatic, explicit, child])).toEqual([{ joined: true }, { joined: true }, { joined: true }])
  expect(client.approval).toHaveBeenCalledTimes(4)
})

it("does not ask for stale/terminal proposals or report a decision after plugin unload", async () => {
  const output = { status: "approval_required", approval_id: "apr_test", action: "masp_subspace_accept" }
  const terminal = { status: "stale" }
  const client = { approval: vi.fn(async () => terminal) } as unknown as MainSpaceClient
  const assert = vi.fn(async () => {})
  const host = { permission: { hook: vi.fn(), assert } } as unknown as PluginHost
  expect(await confirmParticipation(host, client, "ses_1", "agt_1", output)).toEqual(terminal)
  expect(await confirmParticipation(host, client, "ses_1", "agt_1", { error: "CLOSED" })).toEqual({ error: "CLOSED" })
  expect(assert).not.toHaveBeenCalled()

  const lifetime = new AbortController()
  vi.mocked(client.approval).mockClear().mockResolvedValue({ status: "pending", prompt: "Join?" })
  assert.mockImplementation(async () => { lifetime.abort() })
  expect(await confirmParticipation(host, client, "ses_1", "agt_1", output, lifetime.signal)).toBe(output)
  expect(client.approval).toHaveBeenCalledTimes(1)
})
