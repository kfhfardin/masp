import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { adapterHeaders, CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { Platform, UsageStatus } from "@masp/shared"

// LLD 11 §14: what `masp-adapter doctor` says about token usage, per host. Report only: it never changes `ok`, because usage
// is for the owner and nothing a host does depends on it.

export interface ReplacedRecord { platform: Platform; key: string; path: string; at: number; size: number; cursor: number }
export interface UsageHealth {
  status: "reporting" | "silent" | "idle" | "unavailable"
  active_agents?: number
  reporting_agents?: number
  last_usage_at?: number | null
  replaced?: { key: string; path: string; at: number }[]
  note?: string
}

// From MainSpace's status for one host and the records its adapter found replaced. "silent": sessions were active in the last
// day and none had a request counted, so the host may no longer write usage where the adapter reads it. **Core.**
export function planUsageHealth(status: UsageStatus | undefined, replaced: readonly ReplacedRecord[]): UsageHealth {
  const files = replaced.map(r => ({ key: r.key, path: r.path, at: r.at }))
  const extra = files.length ? { replaced: files, note: `${files.length} record(s) were replaced by the host with a shorter file; their usage is not read until the file grows past what was already counted.` } : {}
  if (!status) return { status: "unavailable", ...extra }
  const counts = { active_agents: status.active_agents, reporting_agents: status.reporting_agents, last_usage_at: status.last_usage_at }
  if (status.active_agents === 0) return { status: "idle", ...counts, ...extra }
  if (status.reporting_agents === 0) {
    const silent = `${status.active_agents} session(s) were active in the last day and none reported token usage; the host may no longer record usage where this adapter reads it (LLD 11 §2).`
    return { status: "silent", ...counts, ...(files.length ? { replaced: files } : {}), note: files.length ? `${silent} ${extra.note}` : silent }
  }
  return { status: "reporting", ...counts, ...extra }
}

const read = (file: string): { cursor?: unknown; replaced?: { at?: unknown; size?: unknown; path?: unknown } } | undefined => {
  try { return JSON.parse(readFileSync(file, "utf8")) as never } catch { return undefined }
}
const list = (dir: string): string[] => { try { return readdirSync(dir) } catch { return [] } }

// The usage cursor hints the Claude Code and Codex adapters keep (`<data>/claude-code/usage/`, `<data>/codex/threads/<store>/
// <thread>/usage/`) that note a replaced record. Data only; no host code is loaded.
export function replacedRecords(data: string): ReplacedRecord[] {
  const out: ReplacedRecord[] = []
  const take = (platform: Platform, key: string, file: string) => {
    const v = read(file), r = v?.replaced
    if (r && typeof r.at === "number" && typeof r.size === "number" && typeof r.path === "string" && typeof v?.cursor === "number") out.push({ platform, key, path: r.path, at: r.at, size: r.size, cursor: v.cursor })
  }
  const claude = join(data, "claude-code", "usage")
  for (const name of list(claude)) if (name.endsWith(".json")) take("claude-code", decodeURIComponent(name.slice(0, -5)), join(claude, name))
  const stores = join(data, "codex", "threads")
  for (const store of list(stores)) for (const thread of list(join(stores, store))) take("codex", thread, join(stores, store, thread, "usage", "rollout.json"))
  return out
}

// Asks MainSpace about each host with an installed adapter credential.
export async function usageHealth(data: string, server: string): Promise<Partial<Record<Platform, UsageHealth>>> {
  const replaced = replacedRecords(data)
  const out: Partial<Record<Platform, UsageHealth>> = {}
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    let status: UsageStatus | undefined
    try {
      const res = await fetch(`${server}/v1/usage/status?platform=${platform}`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
      if (res.ok) status = UsageStatus.parse(await res.json())
    } catch { status = undefined }
    out[platform] = planUsageHealth(status, replaced.filter(r => r.platform === platform))
  }
  return out
}
