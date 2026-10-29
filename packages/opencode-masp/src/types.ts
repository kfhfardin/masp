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

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface StorageLike {
  get(key: string): Promise<Json | undefined>
  set(key: string, value: Json): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { prefix: string; after?: string | undefined; limit?: number | undefined }): Promise<{
    entries: readonly { key: string; value: Json }[]
    next?: string | undefined
  }>
}

export interface PluginHost {
  app: { version: string }
  location: { directory: string }
  options: Record<string, unknown>
  storage: StorageLike
  session: {
    get(input: { sessionID: string }): Promise<SessionInfo>
    // Present from OpenCode 2.2.0; absent on older runtimes (the desktop-bundled 2.0.28 CLI). Backfill checks.
    list?: ((input?: SessionListInput) => Promise<SessionListOutput>) | undefined
  }
  event: {
    subscribe(options: { types: string[]; signal?: AbortSignal }): AsyncIterable<SessionEvent>
  }
}
