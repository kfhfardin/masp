import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { summarize, transcriptID } from "./transcript.js"
import type { TranscriptSummary } from "./types.js"

const HEAD_BYTES = 256 * 1024
const TAIL_BYTES = 32 * 1024

// Reads the first HEAD_BYTES of a file as whole lines (the last, possibly cut, line is dropped).
export function readHead(path: string, bytes = HEAD_BYTES): string[] {
  const fd = openSync(path, "r")
  try {
    const buf = Buffer.alloc(bytes)
    const n = readSync(fd, buf, 0, bytes, 0)
    const lines = buf.subarray(0, n).toString("utf8").split("\n")
    if (n === bytes) lines.pop()
    return lines.filter((l) => l.length > 0)
  } finally {
    closeSync(fd)
  }
}

export function readTail(path: string, bytes = TAIL_BYTES): string[] {
  const size = statSync(path).size
  const start = Math.max(0, size - bytes)
  const fd = openSync(path, "r")
  try {
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const lines = buf.subarray(0, size - start).toString("utf8").split("\n").filter((l) => l.length > 0)
    if (start > 0) lines.shift()
    return lines
  } finally {
    closeSync(fd)
  }
}

export interface ScanOptions {
  // Ids already registered or pending: not opened at all.
  known: (id: string) => Promise<boolean>
  // Files not modified since this time are not opened (incremental runs). Undefined: open everything.
  sinceMtimeMs?: number | undefined
}

export interface ScanResult {
  summaries: TranscriptSummary[]   // sessions first, then subagents, each oldest first
  scanned: number
  newestMtimeMs: number
}

// Walks $CLAUDE_CONFIG_DIR/projects/<project>/ for session transcripts and <session>/subagents/ for subagent
// transcripts (LLD §8.5). Reads only the head and tail of each file.
export async function scanTranscripts(configDir: string, opts: ScanOptions): Promise<ScanResult> {
  const projects = join(configDir, "projects")
  const sessions: TranscriptSummary[] = []
  const subagents: TranscriptSummary[] = []
  let scanned = 0
  let newest = 0
  if (!existsSync(projects)) return { summaries: [], scanned, newestMtimeMs: newest }

  const consider = async (file: string, id: string, parentID: string | undefined, into: TranscriptSummary[]) => {
    const st = statSync(file)
    newest = Math.max(newest, st.mtimeMs)
    if (opts.sinceMtimeMs !== undefined && st.mtimeMs <= opts.sinceMtimeMs) return
    if (await opts.known(id)) return
    scanned++
    const summary = summarize(readHead(file), readTail(file), { id, parentID, mtimeMs: st.mtimeMs })
    if (summary) into.push(summary)
  }

  for (const project of readdirSync(projects)) {
    const dir = join(projects, project)
    if (!statSync(dir).isDirectory()) continue
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const st = statSync(path)
      if (st.isFile()) {
        const id = transcriptID(name)
        if (id) await consider(path, id, undefined, sessions)
      } else if (st.isDirectory()) {
        const subDir = join(path, "subagents")
        if (!existsSync(subDir)) continue
        for (const sub of readdirSync(subDir)) {
          const id = transcriptID(sub)
          if (id && statSync(join(subDir, sub)).isFile()) await consider(join(subDir, sub), id, name, subagents)
        }
      }
    }
  }
  const byCreated = (a: TranscriptSummary, b: TranscriptSummary) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  sessions.sort(byCreated)
  subagents.sort(byCreated)
  return { summaries: [...sessions, ...subagents], scanned, newestMtimeMs: newest }
}
