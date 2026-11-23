import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { USAGE_BATCH_MAX, type UsageReport, type UsageSample } from "@masp/shared"

// LLD 11: reading the token counts a host already recorded for each model request, and sending them to MainSpace. Out of band
// by construction: nothing here writes to a host file, prints to a host, touches the Agent record (whose marks keep the
// context block from being given twice), or returns anything that reaches a model (LLD 11 §7).

export const USAGE_PASS_BYTES = 2 * 1024 * 1024

export interface LineAt { offset: number; text: string }
// One model request found in a host's record: its key (to count it once within a pass), the byte offset (or sequence number)
// of its first line, and its counts.
export interface UsageRecord { key: string; start: number; sample: UsageSample }

// The complete lines appended to `path` since byte `cursor`, at most `maxBytes` of them. Opened read-only and closed at once.
// Undefined when the file is missing or shorter than the cursor (the host replaced it): nothing is read then.
// LLD 13 §7.2: the last `bytes` of a host's record, for the size of its newest request at a `Stop`. A first line cut in half is
// not JSON and every parser skips it.
export function readTail(path: string, bytes = 512 * 1024): LineAt[] {
  let size: number
  try { size = statSync(path).size } catch { return [] }
  return readAppended(path, Math.max(0, size - bytes), bytes)?.lines ?? []
}

// The context of the newest request among `records`: everything it sent, cached or not.
export function newestContext(records: readonly UsageRecord[]): { context: number; window?: number | undefined; at?: number | undefined } | undefined {
  const s = records.at(-1)?.sample
  return s ? { context: s.input + s.cache_read + s.cache_write, window: s.context_window, at: s.at } : undefined
}

export function readAppended(path: string, cursor: number, maxBytes = USAGE_PASS_BYTES): { lines: LineAt[]; end: number; eof: boolean; full: boolean } | undefined {
  let fd: number
  try { fd = openSync(path, "r") } catch { return undefined }
  try {
    const size = fstatSync(fd).size
    if (size < cursor) return undefined
    const want = Math.min(maxBytes, size - cursor)
    if (want === 0) return { lines: [], end: cursor, eof: true, full: false }
    const buf = Buffer.allocUnsafe(want)
    const n = readSync(fd, buf, 0, want, cursor)
    const last = buf.lastIndexOf(0x0a, n - 1)
    // A single line longer than the pass: skip past it; a line that is not JSON is ignored by every parser.
    if (last < 0) return n === maxBytes ? { lines: [], end: cursor + n, eof: false, full: true } : { lines: [], end: cursor, eof: false, full: false }
    const lines: LineAt[] = []
    let start = 0
    for (let i = buf.indexOf(0x0a, 0); i >= 0 && i <= last; i = buf.indexOf(0x0a, i + 1)) {
      lines.push({ offset: cursor + start, text: buf.toString("utf8", start, i).replace(/\r$/, "") })
      start = i + 1
    }
    const end = cursor + last + 1
    // `full`: the pass stopped at the byte limit, not at the end of what the host has written.
    return { lines, end, eof: end >= size, full: n === maxBytes && end < size }
  } finally { closeSync(fd) }
}

// One pass over a host file: the samples between `cursor` and the returned `next`. A host can write one request as several
// lines, so a pass that may not have seen all of the last request (cut by the byte limit, or reading a file the host is still
// writing) stops before its first line; the next pass reads it whole. `final` is set when the turn has ended (a Stop hook).
export function usagePass(path: string, cursor: number, parse: (lines: readonly LineAt[]) => UsageRecord[], opts: { final: boolean; maxBytes?: number; maxSamples?: number }): { next: number; samples: UsageSample[] } | undefined {
  const read = readAppended(path, cursor, opts.maxBytes)
  if (!read) return undefined
  let records = parse(read.lines).sort((a, b) => a.start - b.start)
  let next = read.end
  const max = opts.maxSamples ?? USAGE_BATCH_MAX
  if (records.length > max) { next = records[max]!.start; records = records.slice(0, max) }
  else if (!(opts.final && read.eof) && records.length > 0) {
    const last = records.at(-1)!
    // Held back, unless it is the only request and the byte limit cut the pass: then it is counted, so reading never stalls.
    if (last.start > cursor || !read.full) { next = last.start; records = records.slice(0, -1) }
  }
  return { next, samples: records.map(r => r.sample) }
}

export type UsageAnswer = { cursor: number } | { expected: number } | undefined
export interface UsageClient { usage(agentID: string, report: UsageReport): Promise<UsageAnswer> }

// Where the adapter remembers how far it read each session's record: a hint only, one small file per session, apart from the
// Agent record. MainSpace holds the real cursor and corrects a wrong hint. A record the host replaced with a shorter one is
// noted here (`replaced`), so `masp-adapter doctor` can report it; reading resumes, and the note clears, once the file has
// grown past the cursor again.
export interface UsageHint { cursor: number; replaced?: { at: number; size: number; path: string } | undefined }

export class UsageCursors {
  constructor(private readonly dir: string) {}
  private file(key: string) { return join(this.dir, encodeURIComponent(key) + ".json") }
  read(key: string): UsageHint | undefined {
    try {
      const v = JSON.parse(readFileSync(this.file(key), "utf8")) as UsageHint
      return typeof v.cursor === "number" && v.cursor >= 0 ? v : undefined
    } catch { return undefined }
  }
  get(key: string): number | undefined { return this.read(key)?.cursor }
  set(key: string, cursor: number, replaced?: UsageHint["replaced"]): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      const tmp = `${this.file(key)}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, JSON.stringify(replaced ? { cursor, replaced } : { cursor }))
      renameSync(tmp, this.file(key))
    } catch { /* a lost hint costs one corrected report */ }
  }
}

// Reads what a host file holds past the cursor and reports it; when MainSpace's cursor differs, reads again from there.
// A file shorter than the cursor is first checked against MainSpace (an empty report at the hinted cursor): if MainSpace
// holds another cursor the hint was wrong and reading goes on from there; if it holds this one the host replaced the file,
// which is noted for `doctor`. Never throws: usage that is not reported now is read again next time.
export async function reportFile(client: UsageClient, cursors: UsageCursors, key: string, agentID: string, path: string, parse: (lines: readonly LineAt[]) => UsageRecord[], opts: { final: boolean; maxBytes?: number }, now: () => number = Date.now): Promise<number> {
  try {
    const hint = cursors.read(key)
    let cursor = hint?.cursor ?? 0
    for (let attempt = 0; attempt < 3; attempt++) {
      let size: number
      try { size = statSync(path).size } catch { return 0 }
      if (size < cursor) {
        const answer = await client.usage(agentID, { cursor, next: cursor, samples: [] })
        if (!answer) return 0
        if ("expected" in answer) { cursor = answer.expected; cursors.set(key, cursor); continue }
        if (!hint?.replaced) cursors.set(key, cursor, { at: now(), size, path })
        return 0
      }
      const pass = usagePass(path, cursor, parse, opts)
      if (!pass || (pass.next === cursor && pass.samples.length === 0)) return 0
      const answer = await client.usage(agentID, { cursor, next: pass.next, samples: pass.samples })
      if (answer && "cursor" in answer) { cursors.set(key, answer.cursor); return pass.samples.length }
      if (!answer) return 0
      cursor = answer.expected
      cursors.set(key, cursor)
    }
  } catch { /* never in the host's way */ }
  return 0
}
