import { RegisterRequest } from "@masp/shared"
import type { Json, StorageLike } from "./types.js"

export interface AgentRecord {
  agentID: string
  registeredAt: number
}

const AGENTS = "agents/"
const PENDING = "pending/"
const BACKFILL_DONE = "backfillDone"

export class PluginStore {
  constructor(private readonly storage: StorageLike) {}

  async getAgent(sessionID: string): Promise<AgentRecord | undefined> {
    const v = await this.storage.get(AGENTS + sessionID)
    return isAgentRecord(v) ? v : undefined
  }

  setAgent(sessionID: string, rec: AgentRecord): Promise<void> {
    return this.storage.set(AGENTS + sessionID, { agentID: rec.agentID, registeredAt: rec.registeredAt })
  }

  async getPending(sessionID: string): Promise<RegisterRequest | undefined> {
    const v = await this.storage.get(PENDING + sessionID)
    const parsed = RegisterRequest.safeParse(v)
    return parsed.success ? parsed.data : undefined
  }

  setPending(sessionID: string, req: RegisterRequest): Promise<void> {
    return this.storage.set(PENDING + sessionID, req as unknown as Json)
  }

  removePending(sessionID: string): Promise<void> {
    return this.storage.remove(PENDING + sessionID)
  }

  async scanPending(): Promise<RegisterRequest[]> {
    const out: RegisterRequest[] = []
    let after: string | undefined
    do {
      const page = await this.storage.scan({ prefix: PENDING, after, limit: 100 })
      for (const { value } of page.entries) {
        const parsed = RegisterRequest.safeParse(value)
        if (parsed.success) out.push(parsed.data)
      }
      after = page.next
    } while (after)
    return out
  }

  setBackfillDone(at: number, count: number): Promise<void> {
    return this.storage.set(BACKFILL_DONE, { at, count })
  }
}

function isAgentRecord(v: unknown): v is AgentRecord {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as AgentRecord).agentID === "string" &&
    typeof (v as AgentRecord).registeredAt === "number"
  )
}
