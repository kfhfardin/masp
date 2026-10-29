import { z } from "zod"
import { DISCOVERY_TOOLS, type AgentsInput } from "@masp/shared"
import type { AdapterStore, Logger, MainSpaceClient } from "@masp/adapter-core"
import type { ToolEditorLike, ToolInfoLike } from "./types.js"

// The discovery tools, in process (LLD 05 §7.2). Same names, descriptions and shapes as /mcp; the difference is
// identity: the calling session is the agent, so `agent_id` is optional here and ignored when given.
export function discoveryTools(deps: { client: MainSpaceClient; store: AdapterStore; log: Logger }): ToolInfoLike[] {
  const self = async (sessionID: string) => (await deps.store.getAgent(sessionID))?.agentID
  const notRegistered = { error: "NOT_REGISTERED", hint: "this session is not registered with MainSpace yet; try again in a moment" }

  const whoami: ToolInfoLike = {
    name: "masp_whoami",
    description: DISCOVERY_TOOLS.masp_whoami.description.replace(" Pass your agent_id from the [MASP] line in your context.", ""),
    input: z.object({ agent_id: z.string().optional() }),
    execute: async (_input, ctx) => {
      const id = await self(ctx.sessionID)
      const out = id ? await deps.client.whoami(id) : notRegistered
      return { output: out, content: JSON.stringify(out, null, 2) }
    },
  }

  const agents: ToolInfoLike = {
    name: "masp_agents",
    description: DISCOVERY_TOOLS.masp_agents.description.replace(" Pass your agent_id so you are marked as self.", ""),
    input: DISCOVERY_TOOLS.masp_agents.input.omit({ agent_id: true }),
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      const parsed = DISCOVERY_TOOLS.masp_agents.input.omit({ agent_id: true }).safeParse(input ?? {})
      const args: Partial<AgentsInput> = parsed.success ? parsed.data : {}
      if (id) args.agent_id = id
      const out = await deps.client.agents(args)
      return { output: out, content: JSON.stringify(out, null, 2) }
    },
  }

  const describe: ToolInfoLike = {
    name: "masp_describe",
    description: DISCOVERY_TOOLS.masp_describe.description,
    input: DISCOVERY_TOOLS.masp_describe.input.omit({ agent_id: true }),
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { output: notRegistered, content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_describe.input.omit({ agent_id: true }).safeParse(input ?? {})
      if (!parsed.success) return { output: { error: "VALIDATION", issues: parsed.error.issues }, content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const patch: { handle?: string; summary?: string } = {}
      if (parsed.data.handle !== undefined) patch.handle = parsed.data.handle
      if (parsed.data.summary !== undefined) patch.summary = parsed.data.summary
      const r = await deps.client.describe(id, patch)
      const out = r.kind === "ok" ? r.value : { error: (r.body as { error?: string } | null)?.error ?? `HTTP ${r.status}`, ...(typeof r.body === "object" && r.body ? r.body : {}) }
      return { output: out, content: JSON.stringify(out, null, 2) }
    },
  }

  // Box 6 Part 1: the agent's dispatches and the loop closure, same shapes as /mcp.
  const inbox: ToolInfoLike = {
    name: "masp_inbox",
    description: DISCOVERY_TOOLS.masp_inbox.description.replace(" Pass your agent_id from the [MASP] line in your context.", ""),
    input: DISCOVERY_TOOLS.masp_inbox.input.omit({ agent_id: true }),
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { output: notRegistered, content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_inbox.input.omit({ agent_id: true }).safeParse(input ?? {})
      const args = parsed.success ? parsed.data : { state: "pending" as const, limit: 20 }
      const out = await deps.client.inbox(id, args.state, args.limit)
      return { output: out, content: JSON.stringify(out, null, 2) }
    },
  }

  const ack: ToolInfoLike = {
    name: "masp_ack",
    description: DISCOVERY_TOOLS.masp_ack.description.replace(" and your agent_id from the [MASP] line", ""),
    input: DISCOVERY_TOOLS.masp_ack.input.omit({ agent_id: true }),
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { output: notRegistered, content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_ack.input.omit({ agent_id: true }).safeParse(input ?? {})
      if (!parsed.success) return { output: { error: "VALIDATION", issues: parsed.error.issues }, content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const out = await deps.client.ack(parsed.data.dispatch_id, id, parsed.data.note)
      return { output: out, content: JSON.stringify(out, null, 2) }
    },
  }

  return [whoami, agents, describe, inbox, ack]
}

export function registerTools(editor: ToolEditorLike, tools: ToolInfoLike[]): void {
  for (const t of tools) editor.add(t)
}

// The same tools over OpenCode's RPC (POST /api/rpc/masp/tool { input: { sessionID, name, input } }), bound to
// the session named in the call. For local scripts and the integration harness; the model uses the tools above.
export const RPC_DEFINITION = {
  id: "masp",
  methods: {
    tool: {
      input: { type: "object", properties: { sessionID: { type: "string" }, name: { type: "string" }, input: { type: "object" } }, required: ["sessionID", "name"] },
      output: { type: "object" },
    },
  },
}

export function rpcHandlers(tools: ToolInfoLike[]): Record<string, (input: unknown) => Promise<unknown>> {
  return {
    tool: async (raw) => {
      const call = (raw ?? {}) as { sessionID?: string; name?: string; input?: unknown }
      const tool = tools.find((t) => t.name === call.name)
      if (!tool || !call.sessionID) return { error: "UNKNOWN_TOOL", tools: tools.map((t) => t.name) }
      const r = await tool.execute(call.input ?? {}, { sessionID: call.sessionID })
      return r.output ?? {}
    },
  }
}
