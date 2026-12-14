import {
  LOCAL_PRINCIPAL_ID,
  agentID,
  type AgentPublic,
  type EventPublic,
  type Platform,
  type RegisterRequest,
  type RegisterResponse,
  spaceOf,
} from "@masp/shared"
import { mintKey, sha256hex } from "../crypto.js"
import {
  UniqueViolation,
  encodeCursor,
  type AgentRow,
  type ListAgentsOptions,
  type ListEventsOptions,
  type Repository,
} from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { MINUTE } from "@masp/shared"
import { DEFAULTS } from "../config.js"

export interface RegisterResult {
  created: boolean
  body: RegisterResponse
}

export interface ListResult {
  agents: AgentPublic[]
  next_cursor: string | null
}

export const DEFAULT_ACTIVE_WINDOW_MS = DEFAULTS.activeWindowMin * MINUTE

// Presence is derived, never stored as truth: an Agent is online if it did anything within the active window.
// A title is one line of host metadata: control characters and line breaks never reach other agents' context.
const cleanTitle = (title: string | null | undefined): string | undefined => title?.replace(/[\p{Cc}\s]+/gu, " ").trim() || undefined

export class RegistryService {
  // LLD 09 SS-01: work done in the registration transaction of every live Agent (its self-space).
  private registered: (agentID: string, now: number) => void = () => {}
  onLiveRegistration(fn: (agentID: string, now: number) => void): void { this.registered = fn }
  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly clock: () => number = Date.now,
    private readonly activeWindowMs: number = DEFAULT_ACTIVE_WINDOW_MS,
  ) {}

  private cutoff(): number {
    return this.clock() - this.activeWindowMs
  }

  register(req: RegisterRequest): RegisterResult {
    const result = this.registerOnce(req)
    // LLD 15 §6.1: a live session that was given the common-tool tools; a backfill says nothing about the tools a session has.
    if (req.origin === "live" && req.tools_contract !== undefined) this.repo.setToolsContract(result.body.agent_id, req.tools_contract)
    return result
  }

  private registerOnce(req: RegisterRequest): RegisterResult {
    const existing = this.repo.findAgentByHostSession(req.platform, req.host_session_id)
    if (existing) return { created: false, body: toExisting(existing) }

    const now = this.clock()
    // Host timestamps are claims by the client: none may be later than this server's clock, or last_seen's forward-only
    // rule would pin the Agent online (and its @handle held) forever.
    const hostCreated = Math.min(req.host_created_at, now), hostUpdated = Math.min(req.host_updated_at, now)
    const key = mintKey()
    const id = agentID()
    const kind = req.host_parent_session_id ? "subagent" : "thread"
    const live = req.origin === "live"
    const lastSeen = live ? now : hostUpdated

    return this.repo.transaction((): RegisterResult => {
      const parentID =
        kind === "subagent"
          ? this.repo.findAgentByHostSession(req.platform, req.host_parent_session_id!)?.id ?? null
          : null

      const row: AgentRow = {
        id,
        principal_id: LOCAL_PRINCIPAL_ID,
        parent_agent_id: parentID,
        kind,
        platform: req.platform,
        host_session_id: req.host_session_id,
        host_parent_session_id: req.host_parent_session_id ?? null,
        handle: req.handle,
        title: cleanTitle(req.title) ?? null,
        directory: req.directory,
        project_id: req.project_id ?? null,
        model_provider: req.model?.providerID ?? null,
        model_id: req.model?.id ?? null,
        host_version: req.host_version,
        agent_key_hash: sha256hex(key),
        origin: req.origin,
        presence: live ? "online" : "offline",
        created_at: now,
        host_created_at: hostCreated,
        host_updated_at: hostUpdated,
        last_seen: lastSeen,
        first_online_at: live ? now : null,
        summary: null,
        described_at: null,
        agent_title: null,
      }

      try {
        this.repo.insertAgent(row)
      } catch (e) {
        if (!(e instanceof UniqueViolation)) throw e
        const raced = this.repo.findAgentByHostSession(req.platform, req.host_session_id)!
        return { created: false, body: toExisting(raced) }
      }

      this.ledger.append({
        type: "agent.registered",
        actor: LOCAL_PRINCIPAL_ID,
        subject_kind: "agent",
        subject_id: id,
        now,
        payload: {
          platform: req.platform,
          host_session_id: req.host_session_id,
          host_parent_session_id: req.host_parent_session_id ?? null,
          kind,
          parent_agent_id: parentID,
          origin: req.origin,
          handle: req.handle,
          directory: req.directory,
          host_version: req.host_version,
          alive_from: hostCreated,
          last_seen: lastSeen,
        },
      })

      if (live) {
        this.ledger.append({
          type: "agent.online",
          actor: id,
          subject_kind: "agent",
          subject_id: id,
          now,
          payload: { at: now, via: "session.created" },
        })
        this.registered(id, now)
      }

      for (const child of this.repo.linkWaitingChildren(req.platform, req.host_session_id, id)) {
        this.ledger.append({
          type: "agent.parent_linked",
          actor: LOCAL_PRINCIPAL_ID,
          subject_kind: "agent",
          subject_id: child.id,
          now,
          payload: { parent_agent_id: id },
        })
      }

      return {
        created: true,
        body: { agent_id: id, agent_key: key, kind, parent_agent_id: parentID, created: true },
      }
    })
  }

  list(opts: ListAgentsOptions): ListResult {
    const cutoff = this.cutoff()
    const rows = this.repo.listAgents({ ...opts, presence_cutoff: cutoff, limit: opts.limit + 1 })
    const page = rows.slice(0, opts.limit)
    const last = page[page.length - 1]
    return {
      agents: page.map((r) => toPublic(r, cutoff)),
      next_cursor: rows.length > opts.limit && last ? encodeCursor(last) : null,
    }
  }

  get(id: string): AgentPublic | undefined {
    const row = this.repo.getAgent(id)
    return row ? toPublic(row, this.cutoff()) : undefined
  }

  // Activity seen for an Agent (the adapter reports host session events). Moves last_seen forward and, when
  // this takes the Agent from offline to online, writes agent.online with the Agent as actor. A title, when
  // given, mirrors the host's current one: host metadata, not an Agent state change, so no ledger event. The
  // user's own prompt text is never recorded or shared (LLD 09 §16).
  touch(id: string, at: number = this.clock(), title?: string): AgentPublic | undefined {
    return this.repo.transaction(() => {
      const before = this.repo.getAgent(id)
      if (!before) return undefined
      const wasOnline = before.last_seen >= this.cutoff()
      // A reported time is a claim: it may be in the past, never ahead of this clock (see register).
      at = Math.min(at, this.clock())
      this.repo.touchAgent(id, at, cleanTitle(title))
      if (!wasOnline) {
        this.ledger.append({
          type: "agent.online",
          actor: id,
          subject_kind: "agent",
          subject_id: id,
          now: this.clock(),
          payload: { at, via: "activity" },
        })
      }
      return toPublic(this.repo.getAgent(id)!, this.cutoff())
    })
  }

  events(opts: ListEventsOptions): { events: EventPublic[]; next_seq: number } {
    const events = this.repo.listEvents(opts)
    const last = events[events.length - 1]
    return { events, next_seq: last ? last.seq : opts.since }
  }

  health(): boolean {
    try {
      return this.repo.health()
    } catch {
      return false
    }
  }

  // The local Principal: who owns this MainSpace and everything in it. Box 1 has exactly one.
  principal(): PrincipalPublic | undefined {
    const row = this.repo.getPrincipal(LOCAL_PRINCIPAL_ID)
    if (!row) return undefined
    const counts = this.repo.countAgents(row.id, this.cutoff())
    return {
      principal_id: row.id,
      display_name: row.display_name,
      kind: "human",
      created_at: row.created_at,
      agents: {
        total: counts.total ?? 0,
        online: counts.online ?? 0,
        threads: counts.threads ?? 0,
        subagents: counts.subagents ?? 0,
        history: counts.backfill ?? 0,
        by_platform: counts.by_platform,
      },
    }
  }
}

export interface PrincipalPublic {
  principal_id: string
  display_name: string
  kind: "human"
  created_at: number
  agents: {
    total: number
    online: number
    threads: number
    subagents: number
    history: number
    by_platform: Partial<Record<Platform, { total: number; online: number }>>
  }
}

function toExisting(row: AgentRow): RegisterResponse {
  return { agent_id: row.id, kind: row.kind, parent_agent_id: row.parent_agent_id, created: false }
}

// The title shown for an Agent: its own (masp_describe) when it set one, else the host's session title. The source
// travels with it so `forViewer` can keep a host title from the owner while showing the Agent's own words.
export function shownTitle(row: AgentRow): { title: string | null; title_source: "agent" | "host" | null } {
  if (row.agent_title) return { title: row.agent_title, title_source: "agent" }
  return row.title ? { title: row.title, title_source: "host" } : { title: null, title_source: null }
}

export function toPublic(row: AgentRow, presenceCutoff: number): AgentPublic {
  return {
    agent_id: row.id,
    principal_id: row.principal_id,
    platform: row.platform,
    kind: row.kind,
    parent_agent_id: row.parent_agent_id,
    host_session_id: row.host_session_id,
    host_parent_session_id: row.host_parent_session_id,
    handle: row.handle,
    ...shownTitle(row),
    directory: row.directory,
    project_id: row.project_id,
    model: row.model_provider && row.model_id ? { providerID: row.model_provider, id: row.model_id } : null,
    host_version: row.host_version,
    origin: row.origin,
    presence: row.last_seen >= presenceCutoff ? "online" : "offline",
    created_at: row.created_at,
    host_created_at: row.host_created_at,
    host_updated_at: row.host_updated_at,
    last_seen: row.last_seen,
    first_online_at: row.first_online_at,
    summary: row.summary ?? null,
    described_at: row.described_at ?? null,
    space: spaceOf(row.directory),
  }
}
