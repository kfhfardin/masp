// Tunables every adapter shares (the installer, relay and notify worker, and the OpenCode, Claude Code and Codex hosts),
// defined once so the hosts behave alike. Values MainSpace must agree with live in `@masp/shared` (`defaults.ts`).
import { MINUTE, SECOND } from "@masp/shared"

// How long a request to MainSpace may take: a normal call, one inside a host hook that must not hold the turn, and the
// roster read for the context block.
export const CLIENT_TIMEOUT_MS = 5 * SECOND
export const HOOK_CLIENT_TIMEOUT_MS = 2 * SECOND
export const ROSTER_TIMEOUT_MS = 3 * SECOND

// Retries back off from one second, doubling, up to 30 seconds, with jitter.
export const BACKOFF_BASE_MS = SECOND
export const BACKOFF_MAX_MS = 30 * SECOND

// A room message may wake an idle session at most this many times within this window (Claude Code and OpenCode).
export const WAKE_WINDOW_MS = 10 * MINUTE
export const DEFAULT_WAKE_BUDGET = 3

// The tokens one appended message and its one-word reply cost, in the close-out and checkpoint arithmetic.
export const MESSAGE_TOKENS = 60
