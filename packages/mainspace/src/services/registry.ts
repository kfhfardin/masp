import {
  LOCAL_PRINCIPAL_ID,
  agentID,
  type AgentPublic,
  type EventPublic,
  type RegisterRequest,
  type RegisterResponse,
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

export interface RegisterResult {
  created: boolean
  body: RegisterResponse
}

export interface ListResult {
  agents: AgentPublic[]
  next_cursor: string | null
}

export class RegistryService {
  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly clock: () => number = Date.now,
  ) {}

  register(req: RegisterRequest): RegisterResult {
    const existing = this.repo.findAgentByHostSession(req.platform, req.host_session_id)
    if (existing) return { created: false, body: toExisting(existing) }

    const now = this.clock()
    const key = mintKey()
    const id = agentID()
    const kind = req.host_parent_session_id ? "subagent" : "thread"
    const live = req.origin === "live"
    const lastSeen = live ? now : req.host_updated_at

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
        title: req.title ?? null,
        directory: req.directory,
        project_id: req.project_id ?? null,
        model_provider: req.model?.providerID ?? null,
        model_id: req.model?.id ?? null,
        host_version: req.host_version,
        agent_key_hash: sha256hex(key),
        origin: req.origin,
        presence: live ? "online" : "offline",
        created_at: now,
        host_created_at: req.host_created_at,
        host_updated_at: req.host_updated_at,
        last_seen: lastSeen,
        first_online_at: live ? now : null,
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
          alive_from: req.host_created_at,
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
    const rows = this.repo.listAgents({ ...opts, limit: opts.limit + 1 })
    const page = rows.slice(0, opts.limit)
    const last = page[page.length - 1]
    return {
      agents: page.map(toPublic),
      next_cursor: rows.length > opts.limit && last ? encodeCursor(last) : null,
    }
  }

  get(id: string): AgentPublic | undefined {
    const row = this.repo.getAgent(id)
    return row ? toPublic(row) : undefined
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
    const counts = this.repo.countAgents(row.id)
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
      },
    }
  }
}

export interface PrincipalPublic {
  principal_id: string
  display_name: string
  kind: "human"
  created_at: number
  agents: { total: number; online: number; threads: number; subagents: number; history: number }
}

function toExisting(row: AgentRow): RegisterResponse {
  return { agent_id: row.id, kind: row.kind, parent_agent_id: row.parent_agent_id, created: false }
}

function toPublic(row: AgentRow): AgentPublic {
  return {
    agent_id: row.id,
    principal_id: row.principal_id,
    platform: row.platform,
    kind: row.kind,
    parent_agent_id: row.parent_agent_id,
    host_session_id: row.host_session_id,
    host_parent_session_id: row.host_parent_session_id,
    handle: row.handle,
    title: row.title,
    directory: row.directory,
    project_id: row.project_id,
    model: row.model_provider && row.model_id ? { providerID: row.model_provider, id: row.model_id } : null,
    host_version: row.host_version,
    origin: row.origin,
    presence: row.presence,
    created_at: row.created_at,
    host_created_at: row.host_created_at,
    host_updated_at: row.host_updated_at,
    last_seen: row.last_seen,
    first_online_at: row.first_online_at,
  }
}
