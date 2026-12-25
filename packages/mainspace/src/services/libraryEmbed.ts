import type { Repository } from "../db/repository.js"
import type { VectorHit } from "../db/library.js"

// LLD 17 §8.2 and §8.5: the semantic channel of search. One vector for each skill, each section and each rule, from a
// small embedding model that runs inside this process when the owner installed it (`masp embed install`). Vectors are
// made in the background after a commit and compared by a full scan: the skills first, then only the sections of the
// best skills. No query leaves the machine. Without the model nothing here answers and search runs on words alone.

export interface Embedder { model: string; dims: number; embed(texts: string[]): Promise<Float32Array[]> }
export type MeaningHit = { kind: "skill" | "section" | "rule"; entry_id: string; section: string; path: string; title: string; summary: string; score: number }

// A section or rule below this likeness is no candidate: the nearest neighbour of a question nothing answers is still
// near something. With the measured model a right answer has been as low as 0.22 and an unrelated text is under 0.2.
export const MEANING_MIN = 0.2

const unit = (v: Float32Array): Float32Array => {
  let sum = 0
  for (const x of v) sum += x * x
  const norm = Math.sqrt(sum)
  return norm > 0 ? v.map((x) => x / norm) : v
}
const floats = (bytes: Uint8Array): Float32Array => new Float32Array(Uint8Array.from(bytes).buffer)

// The likeness of two unit vectors, and the best of a set, nearest first; equal likeness in the order of the paths. Pure.
export function nearest(query: Float32Array, rows: readonly VectorHit[], limit: number, min = MEANING_MIN): MeaningHit[] {
  const out: MeaningHit[] = []
  for (const row of rows) {
    const v = floats(row.vector)
    if (v.length !== query.length) continue
    let dot = 0
    for (let i = 0; i < v.length; i++) dot += v[i]! * query[i]!
    if (dot >= min) out.push({ kind: row.kind, entry_id: row.entry_id, section: row.section, path: row.path, title: row.title, summary: row.summary, score: dot })
  }
  return out.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, limit)
}

// One vector an entry (§8.5): the mean of its short form (path, title, first sentence) and of its own text in context,
// each of unit length, brought back to unit length. Measured on two corpora (§14.1): the short form alone misses what
// only the body says, the body alone loses the name, and the mean is the best of the three on both. Pure.
export function mean(short: Float32Array, context?: Float32Array): Float32Array {
  if (!context || context.length !== short.length) return unit(short)
  const a = unit(short), b = unit(context)
  return unit(a.map((x, i) => x + b[i]!))
}
// What the vectors are made of is part of their name, so vectors of an earlier form are never compared with these.
const VECTOR_FORM = "#2"

export class LibraryEmbed {
  private embedder: Embedder | undefined
  private loading: Promise<Embedder | undefined> | undefined
  private triedAt = -Infinity
  private indexing = false
  private again = false
  private readonly now: () => number
  private readonly retryMs: number
  constructor(private readonly repo: Repository, private readonly load: () => Promise<Embedder | undefined>, options: { now?: () => number; retryMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.retryMs = options.retryMs ?? 60_000
  }

  // How rules and skills are searched now. Asking is also what looks for the model again once a while has passed, so
  // an install is picked up with no restart.
  state(): "words" | "meaning" {
    if (!this.embedder) void this.ready()
    return this.embedder ? "meaning" : "words"
  }

  async ready(): Promise<Embedder | undefined> {
    if (this.embedder) return this.embedder
    if (this.loading) return this.loading
    if (this.now() - this.triedAt < this.retryMs) return undefined
    this.triedAt = this.now()
    this.loading = this.load().catch(() => undefined).then((found) => {
      this.loading = undefined
      this.embedder = found
      if (found) this.touch()
      return found
    })
    return this.loading
  }

  // A query embeds only its own sentence. Nothing when the model is not there or fails: the search then runs on words.
  async query(text: string): Promise<Float32Array | undefined> {
    const embedder = await this.ready()
    if (!embedder) return undefined
    try { const [vector] = await embedder.embed([text.slice(0, 2_000)]); return vector && unit(vector) } catch { return undefined }
  }

  // Something was catalogued or confirmed: its vectors are made in the background, never on the request that wrote it.
  touch(): void {
    if (!this.embedder) { void this.ready(); return }
    if (this.indexing) { this.again = true; return }
    this.indexing = true
    const timer = setTimeout(() => { void this.drain() }, 50)
    timer.unref?.()
  }
  private async drain(): Promise<void> {
    try { do { this.again = false; while (await this.index() > 0) { /* until nothing is left */ } } while (this.again) }
    catch { /* a failed batch is tried again at the next write */ }
    finally { this.indexing = false }
  }

  // One batch of what has no vector yet under this model. Returns how many were made.
  async index(limit = 32): Promise<number> {
    const embedder = this.embedder
    if (!embedder) return 0
    const model = embedder.model + VECTOR_FORM
    const rows = this.repo.textsWithoutVector(model, limit)
    if (!rows.length) return 0
    const short = await embedder.embed(rows.map((r) => r.text.slice(0, 2_000)))
    const withContext = rows.filter((r) => r.context)
    const long = withContext.length ? await embedder.embed(withContext.map((r) => r.context!)) : []
    const contextOf = new Map(withContext.map((r, i) => [r, long[i]!]))
    this.repo.insertVectors(rows.map((r, i) => ({ kind: r.kind, entry_id: r.entry_id, revision_id: r.revision_id, section: r.section, model, path: r.path, title: r.title, summary: r.summary, vector: new Uint8Array(mean(short[i]!, contextOf.get(r)).buffer) })))
    return rows.length
  }

  // Every skill of the space, most alike first. No floor: skills are ranked here and their sections are judged after.
  nearestSkills(spaceKey: string, query: Float32Array, limit = Infinity): MeaningHit[] {
    return this.embedder ? nearest(query, this.repo.skillVectors(spaceKey, this.embedder.model + VECTOR_FORM), limit, -Infinity) : []
  }
  nearestSections(skillIDs: readonly string[], query: Float32Array, limit = 20): MeaningHit[] {
    return this.embedder && skillIDs.length ? nearest(query, this.repo.sectionVectors([...skillIDs], this.embedder.model + VECTOR_FORM), limit) : []
  }
  nearestRules(spaceKey: string, query: Float32Array, limit = 20): MeaningHit[] {
    return this.embedder ? nearest(query, this.repo.ruleVectors(spaceKey, this.embedder.model + VECTOR_FORM), limit) : []
  }
}
