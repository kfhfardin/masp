import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, unlinkSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { parse } from "smol-toml"
import { FileStore, MainSpaceClient, adapterHeaders } from "@masp/adapter-core"
import { NativeID, SupportedVersion } from "./identity.js"

export const canonical = (path: string): string => {
  const result = realpathSync.native(resolve(path))
  return process.platform === "win32" ? result.toLowerCase() : result
}
export const Enrollment = z.object({ id: NativeID, home: z.string(), sqlite: z.string(), server: z.string().url(), binary: z.string(), hostVersion: SupportedVersion })
export type Enrollment = z.infer<typeof Enrollment>
export const dataDir = () => process.env.MASP_DATA_DIR ?? join(process.env.HOME ?? process.env.USERPROFILE ?? homedir(), ".masp")
export function enrollment(): Enrollment {
  const id = NativeID.parse(process.env.MASP_CODEX_STORE)
  const result = Enrollment.parse(JSON.parse(readFileSync(join(dataDir(), "codex/stores", id + ".json"), "utf8")))
  const home = process.env.CODEX_HOME ?? join(process.env.HOME ?? process.env.USERPROFILE ?? homedir(), ".codex")
  const config = parse(readFileSync(join(home, "config.toml"), "utf8"))
  const sqlite = typeof config.sqlite_home === "string" ? config.sqlite_home : process.env.CODEX_SQLITE_HOME ?? home
  if (result.id !== id || result.server !== process.env.MASP_SERVER || canonical(home) !== result.home || canonical(sqlite) !== result.sqlite) throw new Error("CODEX_STORE_ENROLLMENT_REQUIRED")
  return result
}
export const threadDir = (store: Enrollment, native: string): string => join(dataDir(), "codex/threads", store.id, NativeID.parse(native))
export const threadStore = (store: Enrollment, native: string): FileStore => new FileStore(threadDir(store, native))
export const clientFor = (store: Enrollment): MainSpaceClient => new MainSpaceClient(store.server, 2000, fetch, adapterHeaders("codex", dataDir(), store.server))
export function writeJson(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 }); renameSync(temp, path)
}
export function nativeThreads(store: Enrollment): string[] {
  try { return readdirSync(join(dataDir(), "codex/threads", store.id)).filter(id => NativeID.safeParse(id).success) } catch { return [] }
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
        const pid = Number(readFileSync(path, "utf8"))
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0) } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") unlinkSync(path) }
        }
      } catch { /* Another caller may have released the lock. */ }
      if (Date.now() >= deadline) throw new Error("CODEX_THREAD_BUSY")
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try { return await run(threadStore(store, id)) } finally { unlinkSync(path) }
}
