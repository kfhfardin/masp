// Entry of the relay engine bundle: the part of the relay that belongs to one release. The relay shell loads it by file
// URL, from its own release at start and from a newer installed release when an upgrade lands.
export { RELAY_ENGINE_API, createEngine } from "./relay/engine.js"
export type { CallContext, RelayEngine, ToolCall, ToolResult } from "./relay/engine.js"
