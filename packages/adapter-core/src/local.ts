// The files the universal installer writes and the host adapters read, defined once so the two sides cannot drift:
// where they live, and their shapes. The server never reads these; it has its own data-directory helper.
import { existsSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { codexAccepted } from "@masp/shared"

export const home = (env: NodeJS.ProcessEnv = process.env): string => env.HOME ?? env.USERPROFILE ?? homedir()
// The installation's data directory, absolute: MASP_DATA_DIR, else ~/.masp.
export const maspDataDir = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.MASP_DATA_DIR ?? join(home(env), ".masp"))
export const claudeConfigDir = (env: NodeJS.ProcessEnv = process.env): string => env.CLAUDE_CONFIG_DIR ?? join(home(env), ".claude")
export const codexHomeDir = (env: NodeJS.ProcessEnv = process.env): string => env.CODEX_HOME ?? join(home(env), ".codex")

// A path as the same location everywhere: its real path (through symlinks and junctions), lower-cased on Windows. A path
// that does not exist yet is resolved instead, so a missing location compares as a mismatch rather than throwing.
export const canonicalPath = (path: string): string => {
  const result = existsSync(path) ? realpathSync.native(path) : resolve(path)
  return process.platform === "win32" ? result.toLowerCase() : result
}

// LLD 14 §4.5: whether setup's standing permission applies on this installation. "standing" lets every bound MASP call run
// with no host prompt (joining and secrets still ask through MASP's own form); "ask" leaves the host's permission layer as
// it was. A local MainSpace defaults to standing, a remote one to ask.
export const PermissionsMode = z.enum(["standing", "ask"])
export type PermissionsMode = z.infer<typeof PermissionsMode>
export const isLoopback = (server: string | undefined): boolean => {
  try { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(server ?? "").hostname) || new URL(server ?? "").hostname.startsWith("127.") } catch { return false }
}
export const permissionsFor = (chosen: PermissionsMode | undefined, server: string | undefined): PermissionsMode => chosen ?? (isLoopback(server) ? "standing" : "ask")

// <data>/claude-code/meta.json: written by the installer, read by the Claude Code hook. The hook ignores fields it does not know.
export const ClaudeMeta = z.object({
  server: z.string().optional(),
  hostVersion: z.string().optional(),
  hookPath: z.string().optional(),
  roster: z.object({ enabled: z.boolean().optional(), maxLines: z.number().int().positive().optional() }).passthrough().optional(),
  dispatch: z.object({ enabled: z.boolean().optional(), wakeBudget: z.number().int().nonnegative().optional() }).passthrough().optional(),
  // LLD 11: token usage read from transcripts; on unless turned off.
  usage: z.object({ enabled: z.boolean().optional() }).passthrough().optional(),
  // LLD 14 §4.5; absent means the default for the server's location (permissionsFor).
  permissions: PermissionsMode.optional(),
}).passthrough()
export type ClaudeMeta = z.infer<typeof ClaudeMeta>

// <data>/codex/stores/<id>.json: one Codex store enrollment. Written by the installer, read by the Codex hook and relay binding,
// which refuse it unless it matches the store and server they run against.
export const CodexEnrollment = z.object({
  id: z.string().uuid(),
  home: z.string(),
  sqlite: z.string(),
  server: z.string().url(),
  binary: z.string(),
  hostVersion: z.string().refine((version) => codexAccepted(version), "CODEX_VERSION_UNSUPPORTED"),
})
export type CodexEnrollment = z.infer<typeof CodexEnrollment>
export const codexStoreFile = (data: string, id: string): string => join(data, "codex", "stores", id + ".json")
