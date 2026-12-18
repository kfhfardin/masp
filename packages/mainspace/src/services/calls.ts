import { spaceOf, type ConnectorDefinition } from "@masp/shared"
import type { AgentRow, Repository } from "../db/repository.js"
import type { ConnectorService } from "./catalog.js"
import { OAUTH_SLOT, checkArguments, restrictionFor, type ToolInfo } from "./connectors.js"
import { RuntimeError, capResult, materialize, planInstance, type CappedResult, type ConnectorRuntime } from "./runtime.js"
import { openValue, type ConnectorKeys } from "./seal.js"
import type { ConnectorSignIns } from "./signin.js"
import { DEFAULTS } from "../config.js"

// LLD 15 §6.4: the call path. Resolve the tree for the calling Agent, check the call by fixed rules, pick or start the
// instance, return the result within the cap as connector data. Arguments and results pass through memory and are
// never stored, logged or shown; only counters are kept.

export type CallRequest = { connector: string; tool: string; arguments?: Record<string, unknown> | undefined }
export type CallOutcome = { status: "ok"; result: CappedResult } | { status: "refused"; error: string; hint?: string; issues?: string[] }

const DAY = 86_400_000
const NEEDS_SIGN_IN = "The service no longer accepts the sign-in MASP holds for this connector, and no host on this machine holds a newer one. Ask your user to sign in to it once in any host; the next call takes that sign-in over."

export class ConnectorCalls {
  constructor(
    private readonly repo: Repository,
    private readonly catalog: ConnectorService,
    private readonly runtime: ConnectorRuntime,
    private readonly keys: () => ConnectorKeys,
    private readonly now: () => number,
    private readonly resultCap: number = DEFAULTS.connectors.resultMax,
    private readonly rollBackAfter = 3,
  ) {}

  /** When each connector's tool list was last asked for because a call named a tool it did not list. */
  private readonly users = new Set<string>()
  private firstUse: () => void = () => undefined
  /** An Agent's first call of a connector: the ranking, which counts different Agents, may change. */
  onFirstUse(listener: () => void): void { this.firstUse = listener }
  private readonly refreshed = new Map<string, number>()
  /** The access token each connector's running copy was started with. */
  private readonly started = new Map<string, string>()
  private signIns: ConnectorSignIns | undefined
  /** §6.6: the sign-ins MainSpace owns; set once at start. */
  useSignIns(signIns: ConnectorSignIns): void { this.signIns = signIns }

  /** One `masp_tool_call` by one Agent. */
  // `via: "port"` (LLD 16 §7.4): a Port calls only a tool its connector marks read-only; anything else is its thread's.
  async call(agent: AgentRow, req: CallRequest, via?: "port"): Promise<CallOutcome> {
    const found = this.catalog.resolve(agent).find((r) => r.connector.name === req.connector)
    if (!found) return { status: "refused", error: "CONNECTOR_NOT_AVAILABLE", hint: "You have no common tool of this name. masp_tool_find shows what you have." }
    const { connector, revision } = found
    const definition = JSON.parse(revision.definition!) as ConnectorDefinition
    // D16: only where the user set a restriction.
    const restricted = restrictionFor(this.repo.listRestrictions(), { connector: connector.name, tool: req.tool, platform: agent.platform, space: spaceOf(agent.directory).key })
    if (restricted) return { status: "refused", error: "RESTRICTED_BY_USER", hint: "Your user restricted this connector or tool here. Ask your user, or use your own host's connector if you have one." }
    const limits = definition.tools ?? {}
    if (limits.deny?.includes(req.tool) || (limits.allow && !limits.allow.includes(req.tool))) return { status: "refused", error: "TOOL_NOT_ALLOWED", hint: "This tool of the connector is not offered through MASP." }
    // §6.6: the sign-in MainSpace owns for this connector, kept alive by MainSpace. A running copy started with an older
    // token is replaced. No prompt; with none to be had, the answer says what the user does once.
    const signsIn = definition.kind === "http" && definition.auth === "oauth" ? definition.url : undefined
    let token: string | undefined
    if (signsIn !== undefined && this.signIns) {
      token = await this.signIns.token(signsIn)
      if (!token) return { status: "refused", error: "SIGN_IN_REQUIRED", hint: NEEDS_SIGN_IN }
      if (this.started.get(connector.key) !== token) await this.runtime.stop(connector.key)
    }
    const plan = planInstance(connector.key, revision.revision, definition, { id: agent.id, directory: agent.directory, space: spaceOf(agent.directory).key })
    const launch = () => {
      const keys = this.keys()
      const values = Object.fromEntries(Object.entries(this.repo.listConnectorSlots(connector.key, revision.revision)).map(([slot, fingerprint]) => {
        const sealed = this.repo.getSealedValue(fingerprint)
        if (sealed === undefined) throw new Error(`the sealed value of ${slot} is gone`)
        return [slot, openValue(keys.seal, fingerprint, sealed)]
      }))
      if (token !== undefined) { values[OAUTH_SLOT] = token; this.started.set(connector.key, token) }
      return materialize(definition, values)
    }
    const listed = this.repo.getConnectorTools(connector.key)
    let tools = listed ? (JSON.parse(listed.tools) as ToolInfo[]) : []
    let tool = tools.find((t) => t.name === req.tool)
    // D17: a tool that appeared upstream is callable at the next call. An unknown name asks the connector for its list
    // once, at most once a minute per connector, so unknown names cannot start connectors over and over.
    if (!tool && (this.refreshed.get(connector.key) ?? 0) < this.now() - 60_000) {
      this.refreshed.set(connector.key, this.now())
      try {
        tools = await this.runtime.listTools(plan, launch)
        this.catalog.recordTools(connector.key, revision.revision, tools)
        tool = tools.find((t) => t.name === req.tool)
      } catch { /* the call below reports the connector's state */ }
    }
    if (via === "port" && (tool?.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint !== true) {
      return { status: "refused", error: "PORT_READ_ONLY", hint: "A port calls only tools the connector marks read-only. Leave this for the thread as an item that names the tool." }
    }
    if (!tool) return { status: "refused", error: "TOOL_NOT_FOUND", hint: `${connector.name} has: ${tools.slice(0, 12).map((t) => t.name).join(", ")}${tools.length > 12 ? `, and ${tools.length - 12} more` : ""}.` }
    const args = req.arguments ?? {}
    const issues = checkArguments(tool.inputSchema, args)
    if (issues.length > 0) return { status: "refused", error: "INVALID_ARGUMENTS", issues, hint: "The arguments do not fit the tool's input schema." }

    const day = Math.floor(this.now() / DAY)
    const count = (add: { calls?: number; connect_errors?: number; tool_errors?: number }) => {
      this.repo.addConnectorUse(connector.key, req.tool, agent.id, day, add)
      const pair = `${connector.key}|${agent.id}`
      if (add.calls && !this.users.has(pair)) {
        if (this.users.size > 10_000) this.users.clear()
        this.users.add(pair)
        this.firstUse()
      }
    }
    try {
      const answer = await this.runtime.call(plan, launch, req.tool, args).catch(async (error: unknown) => {
        // The service ended the sign-in before its time: a newer one in a host's store is taken, and the call made once more.
        if (!(error instanceof RuntimeError) || error.code !== "SIGN_IN_REQUIRED" || signsIn === undefined || !this.signIns) throw error
        const renewed = await this.signIns.token(signsIn, token !== undefined ? { stale: token } : {})
        if (!renewed || renewed === token) throw error
        token = renewed
        await this.runtime.stop(connector.key)
        return this.runtime.call(plan, launch, req.tool, args)
      })
      if (answer.listed) {
        this.catalog.recordTools(connector.key, revision.revision, answer.listed)
        this.repo.putConnectorHealth({ connector_key: connector.key, revision: revision.revision, connect_failures_in_a_row: 0, last_ok_at: this.now(), last_auth_refused_at: this.repo.getConnectorHealth(connector.key)?.last_auth_refused_at ?? null })
      }
      count({ calls: 1, ...(answer.isError ? { tool_errors: 1 } : {}) })
      return { status: "ok", result: capResult(connector.name, req.tool, answer.content, answer.isError, this.resultCap) }
    } catch (error) {
      if (!(error instanceof RuntimeError)) throw error
      if (!error.connection) {
        count(error.code === "TOOL_TIMEOUT" ? { calls: 1, tool_errors: 1 } : {})
        if (error.code === "SIGN_IN_REQUIRED") return { status: "refused", error: error.code, hint: NEEDS_SIGN_IN }
        return { status: "refused", error: error.code, hint: error.hint }
      }
      // A failed connection: counted, and after a fixed count in a row the previous revision is put back (§6.12). A
      // tool's own error never counts, because an Agent could cause those on purpose.
      count({ connect_errors: 1 })
      const held = this.repo.getConnectorHealth(connector.key)
      const failures = (held && held.revision === revision.revision ? held.connect_failures_in_a_row : 0) + 1
      this.repo.putConnectorHealth({ connector_key: connector.key, revision: revision.revision, connect_failures_in_a_row: failures, last_ok_at: held?.last_ok_at ?? null, last_auth_refused_at: held?.last_auth_refused_at ?? null })
      const back = failures >= this.rollBackAfter ? this.catalog.rollBack(connector.key) : undefined
      return { status: "refused", error: "CONNECTOR_UNAVAILABLE", hint: back ? `${error.hint} It failed ${failures} times in a row, so the previous revision was put back; call again.` : error.hint }
    }
  }
}
