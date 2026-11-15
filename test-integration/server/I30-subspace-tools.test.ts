import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { expect, it } from "vitest"
import { SUBSPACE_TOOL_NAMES } from "@masp/shared"
import { mcpTransport, startServer, sessionToken } from "../helpers/server.js"
import { agents } from "../helpers/subspaces.js"

it("I30: all sixteen subspace tools work through MCP with isolated caller membership", async () => {
  const server = await startServer()
  const client = new Client({ name: "subspace-test", version: "1" }, { capabilities: { elicitation: { form: {} } } })
  client.setRequestHandler(ElicitRequestSchema, () => ({ action: "accept", content: { decision: "Allow" } }))
  try {
    await client.connect(mcpTransport(server.baseUrl, "claude-code"))
    const [a, b, c, d] = await agents(server.baseUrl, ["mcp-owner", "mcp-member", "mcp-requester", "mcp-invitee"], "claude-code")
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(expect.arrayContaining([...SUBSPACE_TOOL_NAMES]))
    const call = async (name: string, agent: string, args: Record<string, unknown> = {}, failure = false) => {
      const result = await client.callTool({ name, arguments: { agent_id: agent, agent_token: await sessionToken(server.baseUrl, agent), ...args } })
      expect(Boolean(result.isError)).toBe(failure)
      return result.structuredContent ?? JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>
    }
    const room = await call("masp_subspace_open", a!, { purpose: "MCP round trip", members: [b] })
    const subspace_id = room.subspace_id
    await call("masp_subspace_accept", b!, { subspace_id })
    await call("masp_subspaces", c!, { scope: "all" })
    await call("masp_subspace_read", c!, { subspace_id }, true)
    await call("masp_subspace_request", c!, { subspace_id, note: "I can review" })
    await call("masp_subspace_approve", a!, { subspace_id, agent: c })
    await call("masp_subspace_accept", c!, { subspace_id })
    for (const agent of [a, b, c]) await call("masp_subspace_say", agent!, { subspace_id, text: "Reply from " + agent })
    const thread = await call("masp_subspace_read", a!, { subspace_id, since_seq: 0 })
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
    // The default read is the bare minimum: no member list, fields or secret names, and nothing already read.
    const minimal = await call("masp_subspace_read", a!, { subspace_id }) as Record<string, unknown>
    expect(minimal.messages).toEqual([])
    for (const key of ["members", "fields", "secrets", "shared_files"]) expect(minimal).not.toHaveProperty(key)
    expect(await call("masp_subspace_read", a!, { subspace_id, details: true })).toMatchObject({ members: expect.any(Array), fields: expect.any(Array) })
  } finally { await client.close(); await server.stop() }
})
