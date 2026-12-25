// The one place platform knowledge lives in test-integration/. An adapter duty test (test-integration/adapters/)
// is written against this interface and runs once per harness; the harness turns each abstract step into the
// platform's real mechanism (LLD §13.2). Nothing under src/ may import this.
import type { Platform, SubspaceToolName, ConnectorToolName } from "@masp/shared"
import { waitFor } from "../helpers/server.js"

export interface HostSession {
  // The adapter's host_session_id: native OpenCode/Claude ID, or Codex store-scoped concrete-thread ID.
  id: string
  directory: string
}

export interface Seed {
  title: string
  parent?: HostSession | undefined
  directory?: string | undefined
}

export interface AdapterHarness {
  readonly platform: Platform
  readonly activeHookDelivery?: boolean
  // False when the platform runtime this harness needs is absent on this machine; its runs are skipped.
  available(): boolean
  // A fresh, isolated HOME. Nothing is installed or running yet.
  open(): Promise<Rig>
}

export interface Rig {
  readonly home: string
  readonly projectA: string
  readonly projectB: string

  // Sessions that exist before the adapter is installed: what backfill must find. Resolved in order.
  seed(seeds: Seed[]): Promise<HostSession[]>
  // D5 done directly (not through the CLI): adapter configured against serverUrl and the platform ready to emit
  // events for projectA (plus any extra directories). Idempotent; restarts the platform if needed.
  install(serverUrl: string, opts?: { activate?: string[] }): Promise<void>

  // What the user or the platform does.
  openSession(title: string, directory?: string): Promise<HostSession>     // D1 signal
  spawnSubagent(parent: HostSession, title: string): Promise<HostSession>  // D1 signal with a parent
  act(s: HostSession): Promise<void>                                       // D3 signal
  rename(s: HostSession, title: string): Promise<void>                     // the title path

  // Box 2. The user gives the session work (a prompt): fires D3 with the work line and D6 (the context channel).
  // Returns the MASP block the model would see on this platform's channel, when the harness can observe it:
  // Claude Code prints it (additionalContext); OpenCode appends it per request in process, which the API does
  // not expose, so the OpenCode harness returns undefined and I22 asserts the shared effects instead.
  prompt(s: HostSession, text: string): Promise<string | undefined>
  // LLD 09: the host compacts the session's context through its real mechanism (OpenCode: the compact API, which
  // runs a compaction against the loopback model; Claude Code and Codex: SessionStart with source "compact"). Returns
  // the context the host injected at that moment when observable; OpenCode exposes it on the next model request.
  compact(s: HostSession): Promise<string | undefined>
  // Box 2 D7: call a discovery tool the way this platform's model would (OpenCode: the in-process tool bound to
  // the session; Claude Code: MCP with the session's agent_id). Returns the tool's structured output.
  // A common tool's call (LLD 15) answers text, returned as { text } with the blocks joined by a blank line.
  callTool(s: HostSession, name: "masp_whoami" | "masp_agents" | "masp_describe" | "masp_inbox" | "masp_ack" | "masp_approval_status" | SubspaceToolName | ConnectorToolName, input: Record<string, unknown>): Promise<Record<string, unknown>>
  pauseDelivery(): Promise<void>
  allowAllTools(s: HostSession): Promise<void>
  consentPrompts(s: HostSession): Promise<{ id: string; text: string }[]>
  replyConsent(s: HostSession, id: string, decision: "approve" | "deny"): Promise<void>
  recordOutcome(base: string, agentID: string, approvalID: string, decision: "approve_once" | "deny", collect?: boolean): void

  // Box 6 Part 1, duty D8. What the platform last put in front of the session's model through its delivery
  // channel, when observable (OpenCode: the latest synthetic message on the session, read through the service
  // API; Claude Code: the last printed additionalContext or Stop reason). `finishTurn` is the moment a Claude
  // Code turn ends (the Stop hook, with `stopHookActive` for the follow-up); on OpenCode delivery needs no turn
  // boundary, so it is a no-op returning undefined.
  lastModelInput(s: HostSession): Promise<string | undefined>
  modelInputs(s: HostSession): Promise<string[]>
  modelContext(s: HostSession, agentID: string): Promise<string | undefined>
  finishTurn(s: HostSession, stopHookActive?: boolean): Promise<{ blocked: boolean; reason?: string } | undefined>

  // LLD 11. The host's model answers one request in this session with these token counts, recorded the host's own way
  // (Claude Code: transcript records; Codex: the real engine's rollout against the loopback model; OpenCode: the real host's
  // step events against the loopback model). `input` is the uncached input; `cacheRead` what the cache served.
  respond(s: HostSession, usage: { input: number; cacheRead: number; output: number }): Promise<void>
  // The watcher's pass over records written during long turns (Claude Code and Codex); OpenCode needs none.
  sweepUsage(): Promise<void>
  // The mark the adapter stored that this session's context block was given, when the harness can read it.
  contextMark(s: HostSession): unknown
  // How many model requests the host has sent for this Agent, when observable (OpenCode's loopback model); else undefined.
  modelRequestCount(agentID: string): Promise<number | undefined>

  // LLD 13 §7.2, where the host has the mechanism (Claude Code today; Codex after spikes S1–S3): what the built hook prints for
  // the host's PreCompact, and what a resume of a session the host reports as cold prints (the user's line, the model's context).
  preCompact?(s: HostSession): Promise<string>
  resume?(s: HostSession, contextTokens: number, expired: boolean): Promise<{ systemMessage?: string | undefined; context?: string | undefined }>
  // LLD 14 §13.3, where the host has the mechanism (Claude Code): the background hook armed as a turn ends, which may wake the
  // idle session with a continuous room's message (`hook --rewake`, async + asyncRewake). Exit 2 wakes it with `stderr`.
  armRewake?(s: HostSession): Rewake

  // LLD 16. One round of the adapter worker's Port duty against this rig's HOME: the Port sessions and the resumes MainSpace
  // has for this host are started through the host's own command line and run to their end. What the model in them does
  // is written by the test into the text it sends (helpers/fake-host-port.mjs).
  portRound(serverUrl: string, more?: Record<string, string>): Promise<{ code: number; out: string }>
  // LLD 17 §4.4. The adapter worker's folder watch against this rig's HOME, for that many seconds: the rounds the watcher
  // runs all the time. No session of the host takes part.
  watchFolders(serverUrl: string, seconds: number, more?: Record<string, string>): Promise<{ code: number; out: string }>
  // What each Port session, and each thread given a work order as the prompt of a turn (resumed, or woken live), of this rig
  // was given and did, oldest first.
  portRuns(): { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[]
  // The host reports that the session ended (the user closed it).
  endSession(s: HostSession): Promise<void>
  // The thread takes one step of its own work in its turn (a read, an edit, a command), as the host's hooks see it.
  toolStep(s: HostSession, kind: "read" | "edit" | "command", target: string): Promise<void>
  // LLD 16 §19. The thread is in a turn of its own; `ask` runs while it is; the thread then goes on with its turn (one tool
  // step on a host whose hooks see tool calls). Returns what the host gave the thread's model inside that turn after
  // `ask`, or "" when it gave nothing. Claude Code and Codex: what MASP's own hook returned for the tool call, through the
  // installed launcher. OpenCode: what the real host put into the running turn's next model request.
  midTurn(s: HostSession, ask: () => Promise<unknown>): Promise<string>

  // LLD 17 §4.4. The thread is about to make one tool call in its turn: a command, an edit that writes `content` to a file,
  // or a read. `held` says the host refused the call with what MASP's check gave as the reason; otherwise the call is made
  // (an edit writes its file) and `given` is what the host put in front of the model with it. "" when nothing was added.
  // Claude Code and Codex: MASP's own hooks before and after the call, through the installed launcher. OpenCode: the
  // real host's permission step and what the plugin steered into the running turn.
  toolAttempt(s: HostSession, kind: "read" | "edit" | "command", target: string, content?: string): Promise<{ held: boolean; given: string }>

  // Where the check before a tool call is a command the host's user has to approve first (Codex): runs `during` as on a
  // machine whose user has not approved it yet. Absent on a host with no such step.
  withoutCheckBefore?(during: () => Promise<void>): Promise<void>

  // The setup duty, through the real CLI against this rig's HOME.
  seedForeignConfig(): void                                                // something that is not ours and must survive setup
  configText(): string                                                     // the platform's config file as it is now
  ourEntries(): number                                                     // how many MASP entries that config holds
  masp(...args: string[]): { code: number; out: string }
  adapterFilesPresent(): boolean
  // After `masp setup`: bring the platform up on what setup wrote and report whether the adapter is live.
  adapterActive(): Promise<boolean>
  // Box 2 D7 through setup: does the platform now reach MainSpace's tools? (OpenCode: in process, so always true
  // once the plugin is active; Claude Code: the `masp` MCP entry points at serverUrl/mcp.)
  toolsConfigured(serverUrl: string): boolean

  close(): Promise<void>
}

export interface Rewake {
  done: Promise<{ code: number | null; stderr: string }>
  running(): boolean
  kill(): void
}

// Normalise a directory for comparison across OS path styles.
export const normDir = (p: string) => p.replace(/\\/g, "/").toLowerCase()

// Existing room-domain fixtures deliberately approve prompts. I34 separately asserts that prompts
// exist, are session-bound and prevent execution until answered.
export async function consentedTool(rig: Rig, session: HostSession, name: Parameters<Rig["callTool"]>[1], input: Record<string, unknown>): Promise<Record<string, unknown>> {
  let done = false
  const result = rig.callTool(session, name, input).finally(() => { done = true })
  void result.catch(() => {})
  await waitFor(async () => {
    for (const prompt of await rig.consentPrompts(session)) await rig.replyConsent(session, prompt.id, "approve")
    return done
  }, 20000, "consented tool fixture " + name)
  return result
}
