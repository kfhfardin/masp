import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { expect, it } from "vitest"
import { SUBSPACE_TOOL_NAMES } from "@masp/shared"
import { startServer } from "../helpers/server.js"
import { agents } from "../helpers/subspaces.js"

it("I30: all sixteen subspace tools work through MCP with isolated caller membership", async () => {
  const server = await startServer()
  const client = new Client({ name: "subspace-test", version: "1" })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.baseUrl + "/mcp")))
    const [a, b, c, d] = await agents(server.baseUrl, ["mcp-owner", "mcp-member", "mcp-requester", "mcp-invitee"])
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(expect.arrayContaining([...SUBSPACE_TOOL_NAMES]))
    const call = async (name: string, agent: string, args: Record<string, unknown> = {}, failure = false) => {
      const result = await client.callTool({ name, arguments: { agent_id: agent, ...args } })
      expect(Boolean(result.isError)).toBe(failure)
      return result.structuredContent ?? JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>
    }
    const room = await call("masp_subspace_open", a!, { purpose: "MCP round trip", members: [b] })
    const subspace_id = room.subspace_id
    await call("masp_subspaces", c!, { scope: "all" })
    await call("masp_subspace_read", c!, { subspace_id }, true)
    await call("masp_subspace_request", c!, { subspace_id, note: "I can review" })
    await call("masp_subspace_approve", a!, { subspace_id, agent: c })
    for (const agent of [a, b, c]) await call("masp_subspace_say", agent!, { subspace_id, text: "Reply from " + agent })
    const thread = await call("masp_subspace_read", a!, { subspace_id })
    expect((thread.messages as { kind: string }[]).filter(m => m.kind === "say")).toHaveLength(3)
    await call("masp_field_set", b!, { subspace_id, name: "status", type: "text", value: "reviewed" })
    await call("masp_secret_put", a!, { subspace_id, name: "token", for: b, value: "fake-token-for-test" })
    expect(await call("masp_secret_take", b!, { subspace_id, name: "token" })).toMatchObject({ value: "fake-token-for-test" })
    await call("masp_subspace_invite", a!, { subspace_id, agent: d })
    await call("masp_subspace_decline", d!, { subspace_id })
    await call("masp_subspace_request", d!, { subspace_id, note: "try by request" })
    await call("masp_subspace_deny", a!, { subspace_id, agent: d, reason: "not needed" })
    await call("masp_subspace_invite", a!, { subspace_id, agent: d })
    await call("masp_subspace_accept", d!, { subspace_id })
    await call("masp_subspace_leave", d!, { subspace_id })
    await call("masp_subspace_remove", a!, { subspace_id, member: c, reason: "test violation" })
    await call("masp_subspace_close", a!, { subspace_id, note: "done" })
    expect(await call("masp_subspace_read", a!, { subspace_id })).toMatchObject({ state: "closed" })
  } finally { await client.close(); await server.stop() }
})
