import { oneLine } from "./safe.js"

// LLD 14 §4.6 (owner Q16): the typed confirmation, identical on every host. When MASP's form cannot reach the human, the human
// is shown a short code outside the conversation and types `masp allow <code>` or `masp deny <code>` in that Agent's own thread.
// The host's prompt hook takes that exact line, relays it under the host's adapter credential and keeps it from the model.

export interface TypedConfirmation { decision: "allow" | "deny"; code: string }

// Only a prompt that is exactly the typed line, nothing before or after it; anything else passes on unchanged.
export function parseTypedConfirmation(prompt: unknown): TypedConfirmation | undefined {
  if (typeof prompt !== "string") return undefined
  const match = /^\s*masp\s+(allow|deny)\s+([2-9a-hjkmnp-z]{4})\s*$/i.exec(prompt)
  return match ? { decision: match[1]!.toLowerCase() as "allow" | "deny", code: match[2]!.toUpperCase() } : undefined
}

// The line shown to the human (never to the model) after MainSpace took the typed answer.
export function typedOutcome(result: unknown): string {
  const status = result && typeof result === "object" ? (result as { status?: unknown }).status : undefined
  if (status === "executed") return "MASP: confirmed. The Agent will see the result at its next step."
  if (status === "denied") return "MASP: declined. Nothing was joined or shared."
  if (status === "stale" || status === "expired") return "MASP: that request changed or expired, so nothing was done. Ask the Agent to try again."
  if (status === "unknown_code") return "MASP: that code is not valid for this session (wrong, already used or expired). Nothing was done."
  return "MASP could not record your answer (MainSpace unavailable). Nothing was done; type the line again in a moment."
}

// The local notice for a new code (LLD 10 §10 window and system notification), metadata only.
export function typedNotice(entry: { agent_handle: string; code: string; prompt: string }): { title: string; body: string } {
  return { title: "MASP needs your confirmation", body: `${entry.prompt} To answer, type in that session (${entry.agent_handle}): masp allow ${entry.code}  or  masp deny ${entry.code}` }
}

// LLD 14 §13.4 (owner, 2026-11-23): at twice a continuous room's token budget its members' room messages stop starting turns. The
// user lets the room continue by typing `approved` (or `masp approved`), and nothing else, in the thread of the Agent that owns
// the room. The host's prompt hook relays only that it was typed (never the prompt) and the prompt still reaches the model as usual.
export function parseRoomApproval(prompt: unknown): boolean {
  return typeof prompt === "string" && /^\s*(masp\s+)?approved\s*$/i.test(prompt)
}

// The one line after MainSpace let rooms continue, the same on every host; nothing when no room was held.
export function roomApprovalLine(result: unknown): string | undefined {
  const continued = result && typeof result === "object" ? (result as { continued?: unknown }).continued : undefined
  if (!Array.isArray(continued) || continued.length === 0) return undefined
  const names = continued.map((r) => JSON.stringify(oneLine(String((r as { purpose?: unknown }).purpose ?? "")).slice(0, 80))).join(", ")
  return `[MASP] Your user typed approved: the continuous room${continued.length > 1 ? "s" : ""} ${names} held at twice the token budget may continue, with a new allowance.`
}
