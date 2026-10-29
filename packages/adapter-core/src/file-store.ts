import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { RegisterRequest } from "@masp/shared"
import { isAgentRecord, type AdapterStore, type AgentRecord, type Json } from "./store.js"

// AdapterStore over one directory, for adapters that run as a short-lived process per event: nothing survives
// in memory, so agents.json, pending/<id>.json and activity.json are the memory. Writes are atomic (temp file
// then rename) so a sibling process spawned for a parallel event never reads a half-written file. Knows nothing
// about any platform; the adapter chooses the directory.
export class FileStore implements AdapterStore {
  constructor(private readonly dir: string) {
    mkdirSync(join(dir, "pending"), { recursive: true })
  }

  async getAgent(id: string): Promise<AgentRecord | undefined> {
    const v = this.readJson(this.agentsFile)?.[id]
    return isAgentRecord(v) ? v : undefined
  }

  async setAgent(id: string, rec: AgentRecord): Promise<void> {
    const all = this.readJson(this.agentsFile) ?? {}
    all[id] = { agentID: rec.agentID, registeredAt: rec.registeredAt, ...(rec.meta ? { meta: rec.meta } : {}) }
    this.writeAtomic(this.agentsFile, all)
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

  private get agentsFile() { return join(this.dir, "agents.json") }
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
