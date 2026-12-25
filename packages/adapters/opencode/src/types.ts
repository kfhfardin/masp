// The slice of OpenCode's plugin surface this plugin depends on, confirmed against @opencode/plugin 2.2.0.
// Keeping it here (instead of importing the full Context) lets unit tests pass a small fake.

export interface SessionInfo {
  id: string
  parentID?: string | undefined
  projectID: string
  model?: { providerID: string; id: string; variant?: string | undefined } | undefined
  title?: string | undefined
  time: { created: number; updated: number }
  location: { directory: string }
}

export interface SessionCreatedEvent {
  type: "session.created"
  data: {
    sessionID: string
    parentID?: string | undefined
    location: { directory: string }
  }
}

// OpenCode names a session after its first exchange (and on a manual rename).
export interface SessionRenamedEvent {
  type: "session.renamed"
  data: { sessionID: string; title: string }
}

// Any other session event the plugin treats as "this session just did something". Only sessionID is read.
export interface SessionActivityEvent {
  type: string
  data?: { sessionID?: string | undefined } | undefined
}

export type SessionEvent = SessionCreatedEvent | SessionRenamedEvent | SessionActivityEvent

export interface SessionListInput {
  limit?: number | undefined
  cursor?: string | undefined
  archived?: boolean | undefined
}

export interface SessionListOutput {
  data: SessionInfo[]
  cursor: { next?: string | null | undefined }
}

import type { Json } from "@masp/adapter-core"
export type { Json }

export interface StorageLike {
  get(key: string): Promise<Json | undefined>
  set(key: string, value: Json): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { prefix: string; after?: string | undefined; limit?: number | undefined }): Promise<{
    entries: readonly { key: string; value: Json }[]
    next?: string | undefined
  }>
}

// Box 2: the per-request context hook (system prompt and messages) and the in-process tool editor, confirmed
// against @opencode/plugin 2.2.0 (`dist/promise/session.d.ts`, `dist/promise/tool.d.ts`).
export interface SystemPartLike {
  type: "text"
  text: string
}

export interface MessageLike {
  role: "system" | "user" | "assistant" | "tool"
  content: ReadonlyArray<{ type: string; text?: string | undefined }>
}

export interface SessionContextLike {
  readonly sessionID: string
  system: SystemPartLike[]
  messages: MessageLike[]
  tools: Record<string, unknown>
}

export interface Registration {
  dispose(): Promise<void>
}

export interface ToolCallContext {
  readonly sessionID: string
  // Aborted when the user interrupts the call (ends a waited read, LLD 12 §9.4); absent on runtimes that do not pass it.
  readonly abort?: AbortSignal | undefined
}

export interface ToolInfoLike {
  name: string
  description: string
  input: unknown
  execute(input: unknown, context: ToolCallContext): Promise<{ output?: unknown; content?: string }>
  // Code Mode (the desktop runtime's catalog) lists a tool only inside a declared namespace; `pinned` keeps it in
  // the always-shown part of the catalog rather than behind search.
  options?: { namespace?: string; codemode?: boolean; pinned?: boolean } | undefined
}

export interface ToolEditorLike {
  namespace(ns: { name: string; description: string }): void
  add(tool: ToolInfoLike): void
}

export interface PluginHost {
  permission?: {
    assert(input: { sessionID: string; action: string; resources: string[]; save: string[]; metadata: Record<string, unknown> }): Promise<void>
    // The host waits for an asynchronous callback before it decides (measured on OpenCode 2.2, 2026-12-24).
    hook(name: "evaluate", callback: (event: { sessionID: string; action: string; resources?: readonly string[]; effect: "allow" | "ask" | "deny"; metadata?: Record<string, unknown> }) => void | Promise<void>): Promise<Registration>
  }
  app: { version: string }
  location: { directory: string }
  options: Record<string, unknown>
  storage: StorageLike
  session: {
    get(input: { sessionID: string }): Promise<SessionInfo>
    // Present from OpenCode 2.2.0; absent on older runtimes (the desktop-bundled 2.0.28 CLI). Backfill checks.
    list?: ((input?: SessionListInput) => Promise<SessionListOutput>) | undefined
    hook?: (((name: "context" | "compaction" | "generate", cb: (c: SessionContextLike) => Promise<void> | void) => Promise<Registration>)
      // LLD 14 §4.6: the user's prompt before the model sees it (`SessionPrompt` in @opencode/plugin 2.2: `prompt.text` is mutable).
      & ((name: "prompt", cb: (p: { sessionID: string; prompt: { text: string } }) => Promise<void> | void) => Promise<Registration>)) | undefined
    // Box 6 Part 1: a synthetic message is shown to the model as injected context (not the user's words) and
    // starts a turn on an idle session; `delivery: "steer"` reaches a running one between tool calls (S8).
    synthetic?:
      | ((input: { sessionID: string; text: string; description?: string; delivery?: "queue" | "steer"; metadata?: Record<string, unknown> }) => Promise<unknown>)
      | undefined
    // LLD 13 §6: the host's own compaction of a session, and stopping its running turn. Present on OpenCode 2.2.0.
    compact?: ((input: { sessionID: string }) => Promise<unknown>) | undefined
    interrupt?: ((input: { sessionID: string; resume?: boolean }) => Promise<unknown>) | undefined
  }
  event: {
    subscribe(options: { types: string[]; signal?: AbortSignal }): AsyncIterable<SessionEvent>
  }
  // reload rebuilds the tool set for sessions already open, so they get the tools without a new session.
  tool?: { transform(cb: (editor: ToolEditorLike) => void): Promise<Registration>; reload?: (() => Promise<void>) | undefined } | undefined
  // POST /api/rpc/<id>/<method> { input } reaches a registered handler; the plugin exposes its tools this way
  // for scripts and the test harness (there is no HTTP tool-call endpoint).
  rpc?: { register(definition: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>): Promise<Registration> } | undefined
}
