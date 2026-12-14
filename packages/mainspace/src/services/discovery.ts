import { createHash } from "node:crypto"
import {
  type AgentsInput,
  type AgentsOutput,
  type DescribeRequest,
  type RosterEntry,
  type RosterView,
  SUMMARY_MAX,
  TITLE_MAX,
  spaceOf,
} from "@masp/shared"
import type { AgentRow, Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { shownTitle, type RegistryService } from "./registry.js"
import { forViewer, type Viewer } from "./viewer.js"
import { DEFAULT_ACTIVE_WINDOW_MS } from "./registry.js"

export class HandleTaken extends Error {
  override readonly name = "HandleTaken"
  constructor(readonly by: string) {
    super(`handle in use by ${by}`)
  }
}

export class DescribeInvalid extends Error {
  override readonly name = "DescribeInvalid"
}

export interface WhoamiResult extends RosterEntry {
  created_at: number
  origin: "live" | "backfill"
}

// Box 2 (LLD 05): what agents see of each other. The active table is the window's slice of the directory; the
// directory is RegistryService.list with the roster shape. Nothing here knows a platform.
export class DiscoveryService {
  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly registry: RegistryService,
    private readonly clock: () => number = Date.now,
    private readonly activeWindowMs: number = DEFAULT_ACTIVE_WINDOW_MS,
    private readonly rosterMax: number = 200,
  ) {}

  windowMin(): number {
    return this.activeWindowMs / 60_000
  }

  // The small table every agent has in context: active agents, newest activity first, with an etag that changes
  // only when something an agent can see changes.
  active(opts: { windowMin?: number | undefined; space?: string | undefined } = {}, viewer: Viewer = "agent"): RosterView {
    const now = this.clock()
    const windowMs = Math.min(opts.windowMin ?? this.windowMin(), 60) * 60_000
    const cutoff = now - Math.min(windowMs, this.activeWindowMs)
    const rows = this.repo.listAgents({ limit: this.rosterMax, presence: "online", presence_cutoff: cutoff })
    const handles = this.handlesFor(rows)
    const entries = rows
      .map((r) => forViewer(this.entry(r, now, cutoff, handles), viewer))
      .filter((e) => (opts.space ? e.space.key === opts.space : true))
    // The two views differ, so they never share an etag: a cached owner view is never revalidated as an agent view.
    const etag = 'W/"' + createHash("sha256").update(JSON.stringify([viewer, entries.map(fingerprint)])).digest("hex").slice(0, 16) + '"'
    const total = this.repo.countAgents("prn_local", cutoff).total
    return { etag, generated_at: now, window_min: Math.min(windowMs, this.activeWindowMs) / 60_000, total_agents: total, active: entries }
  }

  // Every agent, any presence, paginated. `active_only` narrows to the window. The owner's view has no titles, and its
  // search never matches one, so a query cannot reveal a title either.
  directory(input: AgentsInput, viewer: Viewer = "agent"): AgentsOutput {
    const now = this.clock()
    const cutoff = now - this.activeWindowMs
    const page = this.registry.list({
      limit: input.limit,
      cursor: input.cursor,
      platform: input.platform,
      kind: input.kind,
      presence: input.active_only ? "online" : undefined,
    })
    const rows = page.agents.map((a) => this.repo.getAgent(a.agent_id)!).filter(Boolean)
    const handles = this.handlesFor(rows)
    const q = input.query?.trim().toLowerCase()
    const entries = rows
      .map((r) => forViewer(this.entry(r, now, cutoff, handles), viewer))
      .filter((e) => (input.space ? e.space.key === input.space : true))
      .filter((e) => (q ? [e.handle, e.title ?? "", e.summary ?? "", e.space.name].some((v) => v.toLowerCase().includes(q)) : true))
      .map(({ directory: _d, last_seen: _l, ...e }) => (input.agent_id && e.agent_id === input.agent_id ? { ...e, self: true } : e))
    const counts = this.repo.countAgents("prn_local", cutoff)
    return { agents: entries, next_cursor: page.next_cursor, total: counts.total, total_active: counts.online ?? 0, window_min: this.windowMin() }
  }

  whoami(agentID: string): WhoamiResult | undefined {
    const row = this.repo.getAgent(agentID)
    if (!row) return undefined
    const now = this.clock()
    const entry = this.entry(row, now, now - this.activeWindowMs, this.handlesFor([row]))
    return { ...entry, self: true, created_at: row.created_at, origin: row.origin }
  }

  // The agent's own words about itself. The handle must not be in use by another active agent. Writes
  // agent.described with the agent as actor; a no-op patch writes nothing.
  describe(agentID: string, patch: DescribeRequest): RosterEntry | undefined {
    const now = this.clock()
    const cutoff = now - this.activeWindowMs
    return this.repo.transaction(() => {
      const row = this.repo.getAgent(agentID)
      if (!row) return undefined
      const summary = patch.summary === undefined ? undefined : clean(patch.summary, SUMMARY_MAX)
      const title = patch.title === undefined ? undefined : clean(patch.title, TITLE_MAX)
      const handle = patch.handle
      if (handle !== undefined && handle !== row.handle) {
        const holder = this.repo.findActiveByHandle(handle, cutoff)
        if (holder && holder.id !== agentID) throw new HandleTaken(holder.id)
      }
      const change: Record<string, { from: string | null; to: string | null }> = {}
      if (handle !== undefined && handle !== row.handle) change.handle = { from: row.handle, to: handle }
      // The event records only the Agent's own title, never the host's (privacy P1).
      if (title !== undefined && (title || null) !== (row.agent_title ?? null)) change.title = { from: row.agent_title ?? null, to: title || null }
      if (summary !== undefined && (summary || null) !== (row.summary ?? null)) change.summary = { from: row.summary ?? null, to: summary || null }
      if (Object.keys(change).length === 0) return this.entry(row, now, cutoff, this.handlesFor([row]))
      const patchRow: { handle?: string; title?: string | null; summary?: string | null } = {}
      if (change.handle && handle !== undefined) patchRow.handle = handle
      if (change.title) patchRow.title = title || null
      if (change.summary) patchRow.summary = summary || null
      this.repo.describeAgent(agentID, patchRow, now)
      this.ledger.append({ type: "agent.described", actor: agentID, subject_kind: "agent", subject_id: agentID, now, payload: change })
      const after = this.repo.getAgent(agentID)!
      return this.entry(after, now, cutoff, this.handlesFor([after]))
    })
  }

  private handlesFor(rows: AgentRow[]): Map<string, string> {
    const m = new Map<string, string>()
    for (const r of rows) m.set(r.id, r.handle)
    for (const r of rows) {
      if (r.parent_agent_id && !m.has(r.parent_agent_id)) {
        const p = this.repo.getAgent(r.parent_agent_id)
        if (p) m.set(p.id, p.handle)
      }
    }
    return m
  }

  private entry(r: AgentRow, now: number, cutoff: number, handles: Map<string, string>): RosterEntry {
    return {
      agent_id: r.id,
      handle: r.handle,
      platform: r.platform,
      kind: r.kind,
      parent_handle: r.parent_agent_id ? (handles.get(r.parent_agent_id) ?? null) : null,
      space: spaceOf(r.directory),
      directory: r.directory,
      ...shownTitle(r),
      summary: r.summary ?? null,
      model: r.model_provider && r.model_id ? `${r.model_provider}/${r.model_id}` : null,
      presence: r.last_seen >= cutoff ? "online" : "offline",
      last_seen: r.last_seen,
      seen_ago_s: Math.max(0, Math.round((now - r.last_seen) / 1000)),
    }
  }
}

// What the etag covers: anything an agent can see change. Ages are excluded so a quiet minute is a 304.
function fingerprint(e: RosterEntry): unknown {
  return [e.agent_id, e.handle, e.parent_handle, e.space.key, e.title, e.title_source, e.summary, e.model]
}

// One line, no control characters, bounded.
export function clean(text: string, max: number): string {
  return text.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim().slice(0, max)
}
