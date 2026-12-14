import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync, unlinkSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { parse } from "smol-toml"
import { CodexEnrollment, FileStore, MainSpaceClient, adapterHeaders, canonicalPath, codexHomeDir, codexStoreFile, maspDataDir, HOOK_CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { NativeID } from "./identity.js"

export type Enrollment = CodexEnrollment
export const dataDir = (): string => maspDataDir()
export function enrollment(): Enrollment {
  const id = NativeID.parse(process.env.MASP_CODEX_STORE)
  const result = CodexEnrollment.parse(JSON.parse(readFileSync(codexStoreFile(dataDir(), id), "utf8")))
  const home = codexHomeDir()
  const config = parse(readFileSync(join(home, "config.toml"), "utf8"))
  const sqlite = typeof config.sqlite_home === "string" ? config.sqlite_home : process.env.CODEX_SQLITE_HOME ?? home
  if (result.id !== id || result.server !== process.env.MASP_SERVER || canonicalPath(home) !== result.home || canonicalPath(sqlite) !== result.sqlite) throw new Error("CODEX_STORE_ENROLLMENT_REQUIRED")
  return result
}
export const threadDir = (store: Enrollment, native: string): string => join(dataDir(), "codex/threads", store.id, NativeID.parse(native))
export const threadStore = (store: Enrollment, native: string): FileStore => new FileStore(threadDir(store, native))
export const clientFor = (store: Enrollment): MainSpaceClient => new MainSpaceClient(store.server, HOOK_CLIENT_TIMEOUT_MS, fetch, adapterHeaders("codex", dataDir(), store.server))
export function writeJson(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 }); renameSync(temp, path)
}
export function nativeThreads(store: Enrollment): string[] {
  try { return readdirSync(join(dataDir(), "codex/threads", store.id)).filter(id => NativeID.safeParse(id).success) } catch { return [] }
}
// A thread's lock is left behind when its holder died: its process has ended, or it was killed between creating the file and
// writing its pid, which leaves the file empty (observed 2026-11-24: empty locks failed every Codex hook for five days, since
// the hook's queue pass stopped at the first busy thread). Empty or unreadable after STALE_EMPTY_MS, or older than
// STALE_HELD_MS whatever it says (a Windows pid is reused, and no holder keeps a lock longer than a hook may run), it is stale.
export const STALE_EMPTY_MS = 5_000
export const STALE_HELD_MS = 60_000
export function staleLock(content: string, ageMs: number, alive: (pid: number) => boolean): boolean {
  if (ageMs >= STALE_HELD_MS) return true
  const pid = Number(content.trim())
  if (!content.trim() || !Number.isSafeInteger(pid) || pid <= 0) return ageMs >= STALE_EMPTY_MS
  return !alive(pid)
}
export async function withThread<T>(store: Enrollment, id: string, run: (files: FileStore) => Promise<T>): Promise<T> {
  const dir = threadDir(store, id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, "lock")
  const deadline = Date.now() + 2000
  for (;;) {
    try { writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 }); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      try {
        const content = readFileSync(path, "utf8")
        const ageMs = Date.now() - statSync(path).mtimeMs
        if (staleLock(content, ageMs, (p) => { try { process.kill(p, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH" } })) unlinkSync(path)
      } catch { /* Another caller may have released the lock. */ }
      if (Date.now() >= deadline) throw new Error("CODEX_THREAD_BUSY")
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try { return await run(threadStore(store, id)) } finally { unlinkSync(path) }
}
