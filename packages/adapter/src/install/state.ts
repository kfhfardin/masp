import { DATA_FILES } from "@masp/shared"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { z } from "zod"
import { PermissionsMode, home as userHome, maspDataDir } from "@masp/adapter-core"
import { Platform } from "../catalog.js"

export const HostRecord = z.object({ status: z.string(), files: z.record(z.string()), version: z.string().optional() })
export const InstallState = z.object({ version: z.string(), server: z.string(), runtime: z.string(), node: z.string(), local: z.boolean(), managedAll: z.boolean(), watch: z.boolean(), transport: z.enum(["http", "relay"]), codexCompact: z.number().int().min(0).max(95).optional(), permissions: PermissionsMode.optional(), excluded: z.array(Platform), hosts: z.record(HostRecord), updatedAt: z.number() })
export type InstallState = z.infer<typeof InstallState>
export type HostRecord = z.infer<typeof HostRecord>
export const home = (): string => userHome()
export const dataDir = (): string => maspDataDir()
export const statePath = (data: string) => join(data, DATA_FILES.installDir, DATA_FILES.installState)
export const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")
export const readText = (file: string): string | undefined => existsSync(file) ? readFileSync(file, "utf8") : undefined
export const fileHash = (file: string) => { const text = readText(file); return text === undefined ? "absent" : hash(text) }
export function atomicWrite(file: string, text: string): void {
  if (readText(file) === text) return
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, text, { mode: 0o600 })
  // On Windows a rename over a file another process has open this instant fails (EPERM, EBUSY or EACCES). The relays and
  // the watcher read these files every few seconds, so the rename is tried again for up to two seconds before it fails.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temp, file); return } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 20 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) { rmSync(temp, { force: true }); throw error }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}
export function readState(data: string): InstallState | undefined {
  const text = readText(statePath(data))
  return text === undefined ? undefined : InstallState.parse(JSON.parse(text))
}
export function saveState(data: string, state: InstallState): void { atomicWrite(statePath(data), JSON.stringify(state, null, 2) + "\n") }
export function lock(data: string): () => void {
  const path = join(data, "install", "lock")
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try { mkdirSync(path) } catch { throw new Error(`Installer locked: ${path}. Inspect operation.json and verify the original process has exited before removing a stale lock.`) }
  writeFileSync(join(path, "owner.json"), JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
  return () => rmSync(path, { recursive: true })
}
