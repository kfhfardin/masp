// The slice of Claude Code's hook input this adapter depends on, verified against the official hooks reference
// and Claude Code 2.1.308 (LLD §8.4). The only place Claude Code shapes are named.

export interface HookInputBase {
  session_id: string
  transcript_path?: string | undefined
  cwd: string
  hook_event_name: string
}

export type SessionStartSource = "startup" | "resume" | "clear" | "compact" | "fork"

export interface SessionStartInput extends HookInputBase {
  hook_event_name: "SessionStart"
  source?: SessionStartSource | undefined
  model?: string | undefined
  session_title?: string | undefined
  agent_type?: string | undefined
  // LLD 13 §7.2 step 5 (Claude Code 2.1.251 and later, on `resume` and `fork`): how cold the resumed session is.
  context_tokens?: number | undefined
  prompt_cache_likely_expired?: boolean | undefined
}

export interface SubagentInput extends HookInputBase {
  hook_event_name: "SubagentStart" | "SubagentStop"
  agent_id: string
  agent_type?: string | undefined
  agent_transcript_path?: string | undefined
}

export interface UserPromptInput extends HookInputBase {
  hook_event_name: "UserPromptSubmit"
  prompt?: string | undefined
}

export interface StopInput extends HookInputBase {
  hook_event_name: "Stop"
  // True when this Stop follows a block from a Stop hook (verified 2.1.312): never block again.
  stop_hook_active?: boolean | undefined
}

export interface OtherInput extends HookInputBase {
  hook_event_name: "SessionEnd" | (string & {})
}

export type HookInput = SessionStartInput | SubagentInput | UserPromptInput | StopInput | OtherInput

// What the scanner distils from one transcript file (LLD §8.5).
export interface TranscriptSummary {
  id: string
  parentID?: string | undefined
  directory: string
  createdAt: number
  updatedAt: number
  version?: string | undefined
  model?: string | undefined
  title?: string | undefined
}
