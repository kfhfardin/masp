import type { RegisterRequest } from "@masp/shared"

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface AgentRecord {
  agentID: string
  registeredAt: number
  // Adapter-specific extras (e.g. whether a title has been discovered). The store never interprets them.
  meta?: Record<string, Json> | undefined
}

// What an adapter persists between events, keyed by the platform's own session id. Implementations: PluginStore
// over OpenCode's ctx.storage (long-lived process) and FileStore over a directory (one process per event).
export interface AdapterStore {
  getAgent(hostSessionID: string): Promise<AgentRecord | undefined>
  setAgent(hostSessionID: string, rec: AgentRecord): Promise<void>
  getPending(hostSessionID: string): Promise<RegisterRequest | undefined>
  setPending(hostSessionID: string, req: RegisterRequest): Promise<void>
  removePending(hostSessionID: string): Promise<void>
  scanPending(): Promise<RegisterRequest[]>
  // Activity throttle state. In memory is fine for a long-lived adapter; a per-event adapter persists it.
  getLastReported(hostSessionID: string): Promise<number | undefined>
  setLastReported(hostSessionID: string, at: number | undefined): Promise<void>
}

export function isAgentRecord(v: unknown): v is AgentRecord {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as AgentRecord).agentID === "string" &&
    typeof (v as AgentRecord).registeredAt === "number"
  )
}
