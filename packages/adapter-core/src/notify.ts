import type { PendingInvitation, Platform } from "@masp/shared"
import { PLATFORM_LABEL } from "./roster.js"
import { oneLine } from "./safe.js"

// LLD 10 §10: a local desktop notice when a subspace invitation reaches one of this machine's sessions. Only
// invitations, only metadata, once per invitation. The notice is never consent; the native form decides.

export interface InviteNotice { invitation_id: string; title: string; body: string }

const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max - 1) + "…")
const label = (s: string) => cut(oneLine(s), 60)

export function inviteNotice(platform: Platform, inv: PendingInvitation): InviteNotice {
  return {
    invitation_id: inv.invitation_id,
    title: "MASP invitation",
    body: `${label(inv.by)} invited ${label(inv.agent_handle)} (${PLATFORM_LABEL[platform] ?? platform}, ${label(inv.space)}). Open that session to confirm.`,
  }
}

// Which invitations to announce now, and what to remember. `seen` is undefined on the first check for a platform:
// invitations already waiting then become the baseline without a notice, so only invitations that arrive while the
// worker runs are announced. What is remembered is pruned to the invitations still pending, so it stays small.
export function planInviteNotices(platform: Platform, pending: PendingInvitation[], seen: readonly string[] | undefined): { notices: InviteNotice[]; seen: string[] } {
  const ids = pending.map(i => i.invitation_id)
  if (seen === undefined) return { notices: [], seen: ids }
  const known = new Set(seen)
  return { notices: pending.filter(i => !known.has(i.invitation_id)).map(i => inviteNotice(platform, i)), seen: ids }
}
