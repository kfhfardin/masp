import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { RegisterRequest } from "@masp/shared"
import { isAgentRecord, type AdapterStore, type AgentRecord, type Json } from "./store.js"

// AdapterStore over one directory, for adapters that run as a short-lived process per event: nothing survives
// in memory, so agents/<id>.json, pending/<id>.json and activity.json are the memory. Writes are atomic (temp file
// then rename) so a sibling process spawned for a parallel event never reads a half-written file. Each session's
// record is a file of its own: the record holds the marks that keep the context block from being given twice
// (LLD 05 §6.1), and two hook processes rewriting one shared file at the same moment could lose one of them. Records
// written before this layout are read from the old shared agents.json, which is never written again. Knows nothing
// about any platform; the adapter chooses the directory.
export class FileStore implements AdapterStore {
  constructor(private readonly dir: string) {
    mkdirSync(join(dir, "pending"), { recursive: true })
    mkdirSync(join(dir, "agents"), { recursive: true })
  }

  async getAgent(id: string): Promise<AgentRecord | undefined> {
    const own = this.readJson(this.agentFile(id))
    if (own !== undefined) return isAgentRecord(own) ? own : undefined
    const legacy = this.readJson(this.legacyAgentsFile)?.[id]
    return isAgentRecord(legacy) ? legacy : undefined
  }

  async setAgent(id: string, rec: AgentRecord): Promise<void> {
    this.writeAtomic(this.agentFile(id), { agentID: rec.agentID, registeredAt: rec.registeredAt, ...(rec.meta ? { meta: rec.meta } : {}) })
  }

  async getPending(id: string): Promise<RegisterRequest | undefined> {
    const parsed = RegisterRequest.safeParse(this.readJson(this.pendingFile(id)))
    return parsed.success ? parsed.data : undefined
  }

  async setPending(id: string, req: RegisterRequest): Promise<void> {
    this.writeAtomic(this.pendingFile(id), req as unknown as Json)
  }

  async removePending(id: string): Promise<void> {
    rmSync(this.pendingFile(id), { force: true })
  }

  async scanPending(): Promise<RegisterRequest[]> {
    const out: RegisterRequest[] = []
    for (const name of readdirSync(join(this.dir, "pending")).sort()) {
      if (!name.endsWith(".json")) continue
      const parsed = RegisterRequest.safeParse(this.readJson(join(this.dir, "pending", name)))
      if (parsed.success) out.push(parsed.data)
    }
    return out
  }

  async getLastReported(id: string): Promise<number | undefined> {
    const v = this.readJson(this.activityFile)?.[id]
    return typeof v === "number" ? v : undefined
  }

  async setLastReported(id: string, at: number | undefined): Promise<void> {
    const all = this.readJson(this.activityFile) ?? {}
    if (at === undefined) delete all[id]
    else all[id] = at
    this.writeAtomic(this.activityFile, all)
  }

  private get legacyAgentsFile() { return join(this.dir, "agents.json") }
  private agentFile(id: string) { return join(this.dir, "agents", encodeURIComponent(id) + ".json") }
  private get activityFile() { return join(this.dir, "activity.json") }
  private pendingFile(id: string) { return join(this.dir, "pending", encodeURIComponent(id) + ".json") }

  private readJson(file: string): Record<string, Json> | undefined {
    if (!existsSync(file)) return undefined
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"))
      return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, Json>) : undefined
    } catch {
      return undefined
    }
  }

  private writeAtomic(file: string, value: Json): void {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n")
    renameSync(tmp, file)
  }
}
