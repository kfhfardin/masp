import { execFileSync, spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { codexSupport } from "@masp/shared"
import { Thread } from "./identity.js"
import type { Enrollment } from "./state.js"

// A separate metadata-only client addresses the enrolled store, never an existing host's control channel.
export async function metadata<T>(store: Enrollment, run: (call: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<T>, timeoutMs = 8000): Promise<T> {
  const version = execFileSync(store.binary, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (codexSupport(/^codex-cli\s+(\S+)$/.exec(version)?.[1]) === "unsupported") throw new Error("CODEX_VERSION_UNSUPPORTED")
  const child = spawn(store.binary, ["app-server", "--stdio"], {
    env: { ...process.env, CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }, cwd: store.home,
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  })
  let id = 0
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (e: Error) => void }>()
  const stop = () => { for (const p of pending.values()) p.reject(new Error("CODEX_METADATA_UNAVAILABLE")); pending.clear() }
  child.once("error", stop); child.once("exit", stop)
  const lines = createInterface({ input: child.stdout })
  lines.on("line", text => {
    try {
      const message = JSON.parse(text) as { id?: number; result?: unknown; error?: unknown; method?: string }
      if (message.id === undefined || message.method) return
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error("CODEX_METADATA_UNAVAILABLE"))
      else entry.resolve(message.result)
    } catch { stop() }
  })
  const timer = setTimeout(() => { stop(); child.kill() }, timeoutMs)
  const call = (method: string, params: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
    if (!["initialize", "thread/read", "thread/list", "hooks/list"].includes(method)) { reject(new Error("METADATA_ONLY")); return }
    const next = ++id
    pending.set(next, { resolve, reject }); child.stdin.write(JSON.stringify({ id: next, method, params }) + "\n")
  })
  try {
    await call("initialize", { clientInfo: { name: "masp_metadata", version: "0.1.0" }, capabilities: { experimentalApi: true } })
    child.stdin.write('{"method":"initialized","params":{}}\n')
    return await run(call)
  } finally { clearTimeout(timer); lines.close(); child.stdin.end(); child.kill() }
}
export async function readThread(store: Enrollment, id: string): Promise<Thread> {
  return metadata(store, async call => {
    const result = await call("thread/read", { threadId: id, includeTurns: false }) as { thread: unknown }
    const thread = Thread.parse(result.thread)
    if (thread.id !== id) throw new Error("CODEX_IDENTITY_CONFLICT")
    return thread
  })
}
export async function listThreads(store: Enrollment): Promise<Thread[]> {
  return metadata(store, async call => {
    const threads = new Map<string, Thread>()
    const pageThreads = async (attachedToThreadId?: string) => { for (const archived of [false, true]) {
      let cursor: string | undefined
      const seen = new Set<string>()
      do {
        const page = await call("thread/list", { archived, cursor, attachedToThreadId, limit: 100, useStateDbOnly: true, modelProviders: [], sourceKinds: ["cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"] }) as { data: unknown[]; nextCursor: string | null }
        for (const value of page.data) { const thread = Thread.parse(value); threads.set(thread.id, thread) }
        cursor = page.nextCursor ?? undefined
        if (cursor && seen.has(cursor)) throw new Error("CODEX_CURSOR_REPEATED")
        if (cursor) seen.add(cursor)
      } while (cursor)
    } }
    await pageThreads()
    for (const thread of threads.values()) await pageThreads(thread.id)
    return [...threads.values()]
  }, 60_000)
}
