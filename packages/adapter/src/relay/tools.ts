import { CONNECTOR_TOOLS, CONNECTOR_TOOL_JSON_SCHEMAS, DISCOVERY_TOOLS, DISCOVERY_TOOL_JSON_SCHEMAS, SUBSPACE_TOOLS, SUBSPACE_TOOL_JSON_SCHEMAS, toolAnnotations, toolMeta } from "@masp/shared"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"

export function relayTools(bound = false): Tool[] {
  const definitions = { ...DISCOVERY_TOOLS, ...SUBSPACE_TOOLS, ...CONNECTOR_TOOLS }
  const schemas: Record<string, Record<string, unknown>> = { ...DISCOVERY_TOOL_JSON_SCHEMAS, ...SUBSPACE_TOOL_JSON_SCHEMAS, ...CONNECTOR_TOOL_JSON_SCHEMAS }
  const tools: Tool[] = [
    ...Object.entries(definitions).map(([name, definition]) => {
      const input = schemas[name]!
      return {
        name, description: definition.description,
        inputSchema: { ...input, type: "object" as const, properties: {
          ...(input.properties as Record<string, unknown>),
          agent_id: { type: "string" },
          agent_token: { type: "string", description: "Set by the host hook; leave unset" },
        } },
      }
    }),
    { name: "masp_approval_status", description: "Resume this thread's latest pending native confirmation. Omit approval_id to select it automatically.", inputSchema: { type: "object", properties: { approval_id: { type: "string" }, agent_id: { type: "string" }, agent_token: { type: "string" } }, additionalProperties: false } },
  ]
  // LLD 14 §4.6: annotations on every tool, and the per-call human prompt on joining and secrets (Q14).
  for (const tool of tools) {
    tool.annotations = toolAnnotations(tool.name)
    const meta = toolMeta(tool.name)
    if (meta) tool._meta = meta
  }
  if (bound) for (const tool of tools) {
    delete tool.inputSchema.properties?.agent_id
    delete tool.inputSchema.properties?.agent_token
    tool.inputSchema.required = tool.inputSchema.required?.filter(key => key !== "agent_id" && key !== "agent_token")
    tool.description = tool.description?.replace(/Pass your agent_id[^.]*\./g, "Your identity is bound by the host.")
  }
  return tools
}
