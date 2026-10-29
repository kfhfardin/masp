import { appendFileSync, existsSync, renameSync, statSync } from "node:fs"
import type { Logger } from "@masp/adapter-core"

const CAP_BYTES = 256 * 1024

// The hook must never write to stdout (Claude Code reads it as a decision) and should keep stderr quiet, so
// warnings and errors go to one small file beside the adapter's state. Debug and info are dropped unless
// MASP_HOOK_DEBUG is set. Rotated once when it passes the cap.
export function fileLogger(path: string, debug = Boolean(process.env.MASP_HOOK_DEBUG)): Logger {
  const write = (level: string, msg: string, rest: unknown[]) => {
    try {
      if (existsSync(path) && statSync(path).size > CAP_BYTES) renameSync(path, path + ".1")
      const extra = rest.length ? " " + rest.map((r) => (r instanceof Error ? r.message : JSON.stringify(r))).join(" ") : ""
      appendFileSync(path, `${new Date().toISOString()} ${level} ${msg}${extra}\n`)
    } catch {
      // logging must never fail the hook
    }
  }
  return {
    debug: (m, ...r) => { if (debug) write("debug", m, r) },
    info: (m, ...r) => { if (debug) write("info", m, r) },
    warn: (m, ...r) => write("warn", m, r),
    error: (m, ...r) => write("error", m, r),
  }
}
