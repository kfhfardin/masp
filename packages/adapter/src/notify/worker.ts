import { spawn } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { MainSpaceClient, adapterHeaders, planInviteNotices, typedNotice, type InviteNotice, CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { HeldMessages, PendingInvitationList, Platform, ShareNoticeList, UsageWarningList } from "@masp/shared"
import { atomicWrite } from "../install/state.js"
import { showNotice } from "./desktop.js"
import { planHeldNotices, type HeldNotice } from "./held.js"
import { planUsageNotices, type UsageNotice } from "./usage.js"
import { planShareNotices, type ShareNoticeText } from "./shares.js"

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
      const res = await fetch(`${server}/v1/invitations?platform=${platform}`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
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

// LLD 15 §8.1: a local notice for each common tool one of this machine's Agents shared or changed, once. Returns how many.
export async function checkShareNotices(data: string, server: string, show: (notice: ShareNoticeText) => Promise<boolean> = showNotice): Promise<number> {
  if (!notifyEnabled(data)) return 0
  const file = join(data, "notify", "shares.json")
  const state = read<{ seen?: Partial<Record<Platform, string[]>> }>(file) ?? {}
  const seen = { ...(state.seen ?? {}) }
  let shown = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    let list: ShareNoticeList
    try {
      const res = await fetch(`${server}/v1/connectors/notices?platform=${platform}`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
      if (!res.ok) continue
      list = ShareNoticeList.parse(await res.json())
    } catch { continue }
    const plan = planShareNotices(list.shares, seen[platform])
    seen[platform] = plan.seen
    for (const notice of plan.notices) if (await show(notice)) shown++
  }
  atomicWrite(file, JSON.stringify({ seen }, null, 2) + "\n")
  return shown
}

// LLD 11 §8: a local notice for each new usage warning of this machine's Agents, the same way as an invitation. MainSpace
// remembers which were shown; a warning waiting from before the worker ran is marked without a notice. Returns how many were shown.
export async function checkUsageWarnings(data: string, server: string, show: (notice: UsageNotice) => Promise<boolean> = showNotice, now = Date.now()): Promise<number> {
  if (!notifyEnabled(data)) return 0
  let shown = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    let list: UsageWarningList
    try {
      const res = await fetch(`${server}/v1/usage/warnings?unnotified=1`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
      if (!res.ok) continue
      list = UsageWarningList.parse(await res.json())
    } catch { continue }
    const plan = planUsageNotices(list.warnings, now)
    const mark = (id: string) => fetch(`${server}/v1/usage/warnings/${encodeURIComponent(id)}/notified`, { method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) }).catch(() => undefined)
    for (const id of plan.quiet) await mark(id)
    for (const notice of plan.notices) { await mark(notice.warning_id); if (await show(notice)) shown++ }
  }
  return shown
}

// LLD 12 §9.6: a local notice when room messages have waited for one of this machine's sessions longer than MainSpace's delay.
// One per recipient per 30 minutes, remembered in <data>/notify/held.json. Returns how many were shown.
export async function checkHeldMessages(data: string, server: string, show: (notice: HeldNotice) => Promise<boolean> = showNotice, now = Date.now()): Promise<number> {
  if (!notifyEnabled(data)) return 0
  const file = join(data, "notify", "held.json")
  let shown = read<Record<string, number>>(file) ?? {}
  let count = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    let list: HeldMessages
    try {
      const res = await fetch(`${server}/v1/usage/held?platform=${platform}`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
      if (!res.ok) continue
      list = HeldMessages.parse(await res.json())
    } catch { continue }
    const plan = planHeldNotices(list.held, shown, now, platform)
    shown = plan.shown
    for (const notice of plan.notices) if (await show(notice)) count++
  }
  atomicWrite(file, JSON.stringify(shown, null, 2) + "\n")
  return count
}

// LLD 14 §4.6 (Q16): a local notice with the typed-confirmation code when MASP's form could not reach the human in that
// session. The code goes to the human only, never into a conversation; MainSpace returns each code once. Shown even when
// notices are switched off, because without it the user cannot confirm at all.
export async function checkTypedCodes(data: string, server: string, show: (notice: { title: string; body: string }) => Promise<boolean> = showNotice): Promise<number> {
  let shown = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) continue
    const client = new MainSpaceClient(server, CLIENT_TIMEOUT_MS, fetch, () => headers)
    for (const entry of await client.typedCodes(platform)) if (await show(typedNotice(entry))) shown++
  }
  return shown
}

// LLD 11 §6.2: during a long turn no hook runs, so every 30 seconds the watcher asks each host's adapter to read what its
// transcripts or rollouts gained. It runs the installed host entry points through the launcher, each in its own process
// with no channel into any session; they print nothing and read the host's files read-only.
export async function sweepUsage(data: string, server: string): Promise<void> {
  const launcher = join(data, "runtime", "adapter-launcher.cjs")
  const run = (args: string[]) => new Promise<void>(resolve => {
    const child = spawn(process.execPath, [launcher, ...args], { stdio: "ignore", windowsHide: true })
    const timer = setTimeout(() => { child.kill(); resolve() }, 30_000)
    child.once("error", () => { clearTimeout(timer); resolve() })
    child.once("exit", () => { clearTimeout(timer); resolve() })
  })
  if (adapterHeaders("claude-code", data, server)().authorization) await run(["hook", "--usage-sweep"])
  if (adapterHeaders("codex", data, server)().authorization) {
    let stores: string[] = []
    try { stores = readdirSync(join(data, "codex", "stores")).filter(n => /^[0-9a-f-]{36}\.json$/i.test(n)).map(n => n.slice(0, -5)) } catch { /* no Codex store */ }
    for (const id of stores) await run(["codex-hook", id, "--usage-sweep"])
  }
}
