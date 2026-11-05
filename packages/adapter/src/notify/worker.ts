import { readFileSync } from "node:fs"
import { join } from "node:path"
import { adapterHeaders, planInviteNotices, type InviteNotice } from "@masp/adapter-core"
import { PendingInvitationList, Platform } from "@masp/shared"
import { atomicWrite } from "../install/state.js"
import { showNotice } from "./desktop.js"

// LLD 10 §10: the local worker that tells the user a subspace invitation reached one of this machine's sessions.
// Invitations only; each once; it decides nothing. State and settings live under <data>/notify and never leave the machine.

const read = <T>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as T } catch { return undefined } }
const configPath = (data: string) => join(data, "notify", "config.json")
const statePath = (data: string) => join(data, "notify", "invitations.json")

export function notifyEnabled(data: string): boolean { return read<{ enabled?: boolean }>(configPath(data))?.enabled !== false }
export function setNotify(data: string, enabled: boolean): void { atomicWrite(configPath(data), JSON.stringify({ enabled }, null, 2) + "\n") }

// One check across every host with an installed adapter credential. Returns how many notices were shown.
export async function checkInvitations(data: string, server: string, show: (notice: InviteNotice) => Promise<boolean> = showNotice): Promise<number> {
  if (!notifyEnabled(data)) return 0
  const state = read<{ seen?: Partial<Record<Platform, string[]>> }>(statePath(data)) ?? {}
  const seen = { ...(state.seen ?? {}) }
  let shown = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    let list: PendingInvitationList
    try {
      const res = await fetch(`${server}/v1/invitations?platform=${platform}`, { headers, redirect: "error", signal: AbortSignal.timeout(5_000) })
      if (!res.ok) continue
      list = PendingInvitationList.parse(await res.json())
    } catch { continue }
    const plan = planInviteNotices(platform, list.invitations, seen[platform])
    seen[platform] = plan.seen
    for (const notice of plan.notices) if (await show(notice)) shown++
  }
  atomicWrite(statePath(data), JSON.stringify({ seen }, null, 2) + "\n")
  return shown
}
