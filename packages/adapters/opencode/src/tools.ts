import { CONNECTOR_TOOLS, CONNECTOR_TOOL_JSON_SCHEMAS, CONNECTOR_TOOL_NAMES, DISCOVERY_TOOLS, DISCOVERY_TOOL_JSON_SCHEMAS as J, SUBSPACE_TOOLS, SUBSPACE_TOOL_NAMES, SUBSPACE_TOOL_JSON_SCHEMAS, type AgentsInput } from "@masp/shared"
import type { z } from "zod"
import type { AdapterStore, Logger, MainSpaceClient } from "@masp/adapter-core"
import type { ToolEditorLike, ToolInfoLike } from "./types.js"
import type { PluginHost } from "./types.js"
import { confirmParticipation } from "./consent.js"

// The discovery tools, in process (LLD 05 §7.2). Same names, descriptions and shapes as /mcp; the difference is
// identity: the calling session is the agent, so `agent_id` is never taken. Inputs are declared as plain JSON
// Schema (OpenCode's catalog cannot convert Zod: it skipped the registration silently for the model, found on
// 2.0.28) and validated here with the shared Zod definitions.
export function discoveryTools(deps: { client: MainSpaceClient; store: AdapterStore; log: Logger; host?: PluginHost }): ToolInfoLike[] {
  // MainSpace records a new session before this plugin stores its answer, so a tool called in that moment waits for the
  // registration in flight (at most a few seconds) rather than answering NOT_REGISTERED.
  const self = async (sessionID: string) => {
    for (let waited = 0; ; waited += 100) {
      const agent = await deps.store.getAgent(sessionID)
      if (agent) return agent.agentID
      if (waited >= 5_000 || !(await deps.store.getPending?.(sessionID))) return undefined
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const notRegistered = { error: "NOT_REGISTERED", hint: "this session is not registered with MainSpace yet; try again in a moment" }

  const whoami: ToolInfoLike = {
    name: "masp_whoami",
    description: DISCOVERY_TOOLS.masp_whoami.description.replace(" Pass your agent_id from the [MASP] line in your context.", ""),
    input: J.masp_whoami,
    execute: async (_input, ctx) => {
      const id = await self(ctx.sessionID)
      const out = id ? await deps.client.whoami(id) : notRegistered
      return { content: JSON.stringify(out) }
    },
  }

  const agents: ToolInfoLike = {
    name: "masp_agents",
    description: DISCOVERY_TOOLS.masp_agents.description.replace(" Pass your agent_id so you are marked as self.", ""),
    input: J.masp_agents,
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      const parsed = DISCOVERY_TOOLS.masp_agents.input.omit({ agent_id: true }).safeParse(input ?? {})
      const args: Partial<AgentsInput> = parsed.success ? parsed.data : {}
      if (id) args.agent_id = id
      const out = await deps.client.agents(args)
      return { content: JSON.stringify(out) }
    },
  }

  const describe: ToolInfoLike = {
    name: "masp_describe",
    description: DISCOVERY_TOOLS.masp_describe.description,
    input: J.masp_describe,
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_describe.input.omit({ agent_id: true }).safeParse(input ?? {})
      if (!parsed.success) return { content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const patch: { handle?: string; title?: string; summary?: string } = {}
      if (parsed.data.handle !== undefined) patch.handle = parsed.data.handle
      if (parsed.data.title !== undefined) patch.title = parsed.data.title
      if (parsed.data.summary !== undefined) patch.summary = parsed.data.summary
      const r = await deps.client.describe(id, patch)
      const out = r.kind === "ok" ? r.value : { error: (r.body as { error?: string } | null)?.error ?? `HTTP ${r.status}`, ...(typeof r.body === "object" && r.body ? r.body : {}) }
      return { content: JSON.stringify(out) }
    },
  }

  // Box 6 Part 1: the agent's dispatches and the loop closure, same shapes as /mcp.
  const inbox: ToolInfoLike = {
    name: "masp_inbox",
    description: DISCOVERY_TOOLS.masp_inbox.description.replace(" Pass your agent_id from the [MASP] line in your context.", ""),
    input: J.masp_inbox,
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_inbox.input.omit({ agent_id: true }).safeParse(input ?? {})
      const args = parsed.success ? parsed.data : { state: "pending" as const, limit: 20 }
      const out = await deps.client.inbox(id, args.state, args.limit)
      return { content: JSON.stringify(out) }
    },
  }

  const ack: ToolInfoLike = {
    name: "masp_ack",
    description: DISCOVERY_TOOLS.masp_ack.description.replace(" and your agent_id from the [MASP] line", ""),
    input: J.masp_ack,
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const parsed = DISCOVERY_TOOLS.masp_ack.input.omit({ agent_id: true }).safeParse(input ?? {})
      if (!parsed.success) return { content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const out = await deps.client.ack(parsed.data.dispatch_id, id, parsed.data.note)
      return { content: JSON.stringify(out) }
    },
  }

  const subspaceTools: ToolInfoLike[] = SUBSPACE_TOOL_NAMES.map((name) => ({
    name, description: SUBSPACE_TOOLS[name].description, input: SUBSPACE_TOOL_JSON_SCHEMAS[name],
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const parsed = SUBSPACE_TOOLS[name].input.safeParse(input ?? {})
      if (!parsed.success) return { content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const output = await deps.client.subspaceCall(name, parsed.data, id, ctx.abort)
      return { content: JSON.stringify(deps.host ? await confirmParticipation(deps.host, deps.client, ctx.sessionID, id, output) : output) }
    },
  }))
  const approval: ToolInfoLike = {
    name: "masp_approval_status", description: "Resume this thread's latest pending native confirmation; no ID is needed. Handle IDs yourself rather than asking the user to copy them. An explicit approval_id checks a particular result.",
    input: { type: "object", properties: { approval_id: { type: "string" } } },
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const approvalID = (input as { approval_id?: unknown })?.approval_id
      if (approvalID !== undefined && typeof approvalID !== "string") return { content: '{"error":"VALIDATION"}' }
      const out = await deps.client.approval(id, approvalID)
      if (out.status !== "pending" || !deps.host) return { content: JSON.stringify(out) }
      return { content: JSON.stringify(await confirmParticipation(deps.host, deps.client, ctx.sessionID, id, { ...out, status: "approval_required" })) }
    },
  }
  // LLD 15 §6.1: the common tools. The plugin runs in OpenCode's own process, so a share reads the named variables here.
  const connectorTools: ToolInfoLike[] = CONNECTOR_TOOL_NAMES.map((name) => ({
    name, description: CONNECTOR_TOOLS[name].description, input: CONNECTOR_TOOL_JSON_SCHEMAS[name],
    execute: async (input, ctx) => {
      const id = await self(ctx.sessionID)
      if (!id) return { content: JSON.stringify(notRegistered) }
      const parsed = (CONNECTOR_TOOLS[name].input as z.ZodObject<z.ZodRawShape>).omit({ agent_id: true }).strict().safeParse(input ?? {})
      if (!parsed.success) return { content: JSON.stringify({ error: "VALIDATION", issues: parsed.error.issues }) }
      const out = await deps.client.connectorTool(name, parsed.data, id, process.env, ctx.abort)
      return { content: "text" in out && Array.isArray(out.text) ? out.text.join("\n\n") : JSON.stringify(out) }
    },
  }))
  return [whoami, agents, describe, inbox, ack, ...subspaceTools, approval, ...connectorTools]
}

export const TOOL_NAMESPACE = { name: "masp", description: "MASP: who you are, which other agents are active and what they are doing, your own handle and summary, dispatches sent to you and their acknowledgement." }

// Without a namespace a tool never reaches the model on a Code Mode runtime (found on 2.0.28: the handlers ran
// over RPC while no session could call them). Pinned so they sit in the catalog's always-shown part.
export function registerTools(editor: ToolEditorLike, tools: ToolInfoLike[]): void {
  editor.namespace(TOOL_NAMESPACE)
  for (const t of tools) editor.add({ ...t, options: { namespace: TOOL_NAMESPACE.name, pinned: true } })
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
      if (!r.content) return {}
      // A common tool's result is the connector's own text, not JSON (LLD 15 §6.4).
      try { return JSON.parse(r.content) as unknown } catch { return { text: r.content } }
    },
  }
}
