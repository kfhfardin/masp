import { DISCOVERY_TOOLS, DISCOVERY_TOOL_JSON_SCHEMAS, SUBSPACE_TOOLS, SUBSPACE_TOOL_JSON_SCHEMAS } from "@masp/shared"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"

export function relayTools(): Tool[] {
  const definitions = { ...DISCOVERY_TOOLS, ...SUBSPACE_TOOLS }
  const schemas: Record<string, Record<string, unknown>> = { ...DISCOVERY_TOOL_JSON_SCHEMAS, ...SUBSPACE_TOOL_JSON_SCHEMAS }
  return [
    ...Object.entries(definitions).map(([name, definition]) => {
      const input = schemas[name]!
      return {
        name, description: definition.description,
        inputSchema: { ...input, type: "object" as const, properties: {
          ...(input.properties as Record<string, unknown>),
          agent_id: { type: "string", description: "Bound by the host hook" },
          agent_token: { type: "string", description: "Injected by the host hook; leave unset" },
        } },
      }
    }),
    { name: "masp_approval_status", description: "Resume this thread's latest pending native confirmation. Omit approval_id to select it automatically.", inputSchema: { type: "object", properties: { approval_id: { type: "string" }, agent_id: { type: "string" }, agent_token: { type: "string" } }, additionalProperties: false } },
  ]
}
