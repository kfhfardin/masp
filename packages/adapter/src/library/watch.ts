import { CLIENT_TIMEOUT_MS, LibraryHooks, MainSpaceClient, adapterHeaders, home, libraryStamp, memoryCheckState, planWatch, type WatchedFolders } from "@masp/adapter-core"
import { Platform } from "@masp/shared"

// LLD 17 §4.4: the folder watch. A rule or skill file changed outside a tool call (an editor, a pull) is seen by no hook,
// so the worker looks at the folders of every open session and catalogues them when they changed, for that session's
// Agent and under its host's adapter credential. It reads a file only when a folder's stamp changed and has been quiet
// for two seconds. It decides nothing: MainSpace makes of the files what it makes of them at a start.

export type OpenAgent = { agent_id: string; directory: string; kind: string; last_seen: number }
export type OpenFolder = { agent: string; dir: string }
export type FolderWatch = { folders: Map<string, WatchedFolders>; open: Map<Platform, OpenFolder[]>; listedAt: number; restUntil: number }
export const newFolderWatch = (): FolderWatch => ({ folders: new Map(), open: new Map(), listedAt: 0, restUntil: 0 })

const LIST_EVERY_MS = 5_000
const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "")

// One Agent for each directory that has an open session: a thread before a subagent, then the one seen last. Pure.
export function openFolders(agents: readonly OpenAgent[]): OpenFolder[] {
  const best = new Map<string, OpenAgent>()
  for (const agent of agents) {
    if (!agent.directory) continue
    const key = slash(agent.directory), held = best.get(key)
    const better = !held || (held.kind === "subagent" && agent.kind !== "subagent") || ((held.kind === "subagent") === (agent.kind === "subagent") && agent.last_seen > held.last_seen)
    if (better) best.set(key, agent)
  }
  return [...best].map(([dir, agent]) => ({ agent: agent.agent_id, dir })).sort((a, b) => a.dir.localeCompare(b.dir))
}

async function openAgents(server: string, platform: Platform, headers: Record<string, string>): Promise<OpenAgent[] | undefined> {
  try {
    const res = await fetch(`${server}/v1/agents?platform=${platform}&active_only=1&limit=500`, { headers, redirect: "error", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
    if (!res.ok) return undefined
    return (await res.json() as { agents: OpenAgent[] }).agents
  } catch { return undefined }
}

// One round over every host with an installed credential. Returns how many times folders were catalogued. A round that
// took long is followed by a rest of nine times as long, so the watch never takes more than a tenth of a processor.
export async function folderRound(data: string, server: string, watch: FolderWatch, env: NodeJS.ProcessEnv = process.env, now: () => number = Date.now): Promise<number> {
  if (env.MASP_LIBRARY === "off") return 0
  const began = now()
  if (began < watch.restUntil) return 0
  const relist = began - watch.listedAt >= LIST_EVERY_MS
  const userHome = home(env), stamps = new Map<string, string>()
  let sent = 0
  for (const platform of Platform.options) {
    const headers = adapterHeaders(platform, data, server)
    if (!headers().authorization) { watch.open.delete(platform); continue }
    if (relist) { const list = await openAgents(server, platform, headers()); if (list) watch.open.set(platform, openFolders(list)) }
    const hooks = new LibraryHooks({ client: new MainSpaceClient(server, CLIENT_TIMEOUT_MS, fetch, headers), state: memoryCheckState(), home: userHome })
    for (const { agent, dir } of watch.open.get(platform) ?? []) {
      const key = `${platform}\n${dir}`
      let stamp = stamps.get(dir)
      try { stamp ??= libraryStamp({ dir, home: userHome }) } catch { continue }
      stamps.set(dir, stamp)
      const plan = planWatch(watch.folders.get(key), stamp, now())
      watch.folders.set(key, plan.next)
      if (!plan.send) continue
      // §9.5: the folders are read, and sent only if they are still as they were stamped; if not, the watch starts over.
      const taken = await hooks.catalogue(agent, dir, () => libraryStamp({ dir, home: userHome }) === stamp)
      if (taken) { watch.folders.set(key, { ...plan.next, sent: stamp }); sent++ }
    }
  }
  if (relist) watch.listedAt = began
  const took = now() - began
  watch.restUntil = took > 50 ? now() + Math.min(30_000, took * 9) : 0
  return sent
}
