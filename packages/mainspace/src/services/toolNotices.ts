import { TOOLS_CONTRACT, TOOL_NOTICE_REF } from "@masp/shared"
import type { AgentRow, Repository } from "../db/repository.js"
import type { ConnectorService } from "./catalog.js"
import { toolChangeNotice, type CurrentTool, type SeenTools } from "./connectors.js"

// LLD 15 §6.11: every Agent has a change at its next update. MainSpace keeps, per Agent, the set it was last told of
// (`agent.tools_seen`: connector name to revision) and owes it one line for what changed since: queued like the other
// system notices, so it reaches the model at the tail of its next request and never starts a turn. Only sessions whose
// adapter gave them the three tools (`agent.tools_contract`) are told anything.

export { TOOL_NOTICE_REF }
const DAY = 86_400_000
const RECENT_MS = 3_600_000

type Stored = SeenTools & { "#day"?: number; "#lines"?: number }
export type NoticeSink = (agentID: string, text: string, ref: string) => void

export class ToolNotices {
  constructor(private readonly repo: Repository, private readonly catalog: ConnectorService, private readonly send: NoticeSink, private readonly now: () => number) {}

  private current(agent: AgentRow): Record<string, CurrentTool> {
    const out: Record<string, CurrentTool> = {}
    for (const { connector, revision } of this.catalog.resolve(agent)) {
      const reach = revision.scope_kind === "all" ? "all agents" : revision.scope_kind === "host" ? `${revision.scope_value} agents` : "this space"
      const by = revision.pushed_by_agent_id ? this.repo.getAgent(revision.pushed_by_agent_id)?.handle ?? "an agent" : revision.via === "system" ? "MASP" : "your owner"
      out[connector.name] = { revision: revision.revision, by, reach, called: this.repo.connectorUseSince(connector.key, 0).some((u) => u.agent_id === agent.id) }
    }
    return out
  }

  /**
   * The line one Agent is owed now, sent and remembered. A session without the three tools gets nothing; a session seen
   * for the first time is given its set without a line, because its context line already names it.
   */
  forAgent(agentID: string): string | undefined {
    const agent = this.repo.getAgent(agentID)
    if (!agent || (agent.tools_contract ?? 0) < TOOLS_CONTRACT) return undefined
    const stored = agent.tools_seen ? (JSON.parse(agent.tools_seen) as Stored) : undefined
    const current = this.current(agent)
    const today = Math.floor(this.now() / DAY)
    if (!stored) {
      this.repo.setToolsSeen(agent.id, JSON.stringify({ ...Object.fromEntries(Object.entries(current).map(([n, t]) => [n, t.revision])), "#day": today, "#lines": 0 }))
      return undefined
    }
    const lines = stored["#day"] === today ? stored["#lines"] ?? 0 : 0
    const seen: SeenTools = Object.fromEntries(Object.entries(stored).filter(([k]) => !k.startsWith("#")))
    const { line, next } = toolChangeNotice(seen, current, lines)
    if (line === undefined && JSON.stringify(next) === JSON.stringify(seen)) return undefined
    this.repo.setToolsSeen(agent.id, JSON.stringify({ ...next, "#day": today, "#lines": lines + (line ? 1 : 0) }))
    if (line) this.send(agent.id, line, `${TOOL_NOTICE_REF}${today}_${lines + 1}`)
    return line
  }

  /** After a change of the catalog: the Agents active in the last hour are told now; any other at its next prompt. */
  afterChange(): void {
    const cutoff = this.now() - RECENT_MS
    for (const agent of this.repo.listAgents({ limit: 1000, presence: "online", presence_cutoff: cutoff })) {
      if ((agent.tools_contract ?? 0) >= TOOLS_CONTRACT) this.forAgent(agent.id)
    }
  }
}
