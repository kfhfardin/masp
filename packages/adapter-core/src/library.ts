import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { ENTRY_PATH, REGISTRY_LIMITS } from "@masp/shared"

// LLD 17 §9.1: what an adapter finds when an Agent starts. It reads the rules folders and, in every skill folder a
// host reads, the skills that joined the registry, for the Agent's project (from its directory up to the repository root) and for its user, and hashes what it
// finds. No model, no tool call, no person; nothing is written anywhere. MainSpace is then told what was found by
// manifest and asks only for what it does not hold.

export type LibraryScope = "space" | "all"

// A file of a skill other than its SKILL.md. A Markdown file carries its text; any other is listed and never carried.
export type LibraryFile = { path: string; sha256: string; size: number; text?: string }

export type FoundRule = { kind: "rule"; scope: LibraryScope; path: string; sources: string[]; sha256: string; text: string }
export type FoundSkill = { kind: "skill"; scope: LibraryScope; name: string; sources: string[]; sha256: string; text: string; files: LibraryFile[] }
export type FoundEntry = FoundRule | FoundSkill

export type LibraryRead = {
  entries: FoundEntry[]
  // What was left out, with the reason an Agent or the owner can act on.
  skipped: { source: string; reason: string }[]
}

export type ManifestEntry = { kind: "rule" | "skill"; scope: LibraryScope; key: string; sha256: string; sources: string[] }

export const RULES_ROOT = ".agents/rules"
// The project skill folders of the three hosts, and each one's user folder under the home directory (§3, §7.2).
export const PROJECT_SKILL_ROOTS = [".claude/skills", ".agents/skills", ".opencode/skills", ".codex/skills"]
export const USER_SKILL_ROOTS = [".claude/skills", ".agents/skills", ".config/opencode/skills", ".codex/skills"]

const MAX_FILES = 300
const MAX_DEPTH = 5
const MAX_BYTES = 5 * 1024 * 1024
const SKIP = new Set(["node_modules", ".git"])

// A skill joins the registry when its author says so: its front matter has a `masp` block, `masp: {}` at the least (D23).
// Any other skill stays its host's own: it is not read, not sent and not checked. Pure.
export function joinsRegistry(skillText: string): boolean {
  const front = /^\uFEFF?---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(skillText.replace(/\r\n?/g, "\n"))?.[1]
  return front !== undefined && /^masp:/m.test(front)
}

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const slash = (p: string) => p.replace(/\\/g, "/")

// The Agent's directory and each one above it up to the repository root, nearest first. Outside a repository, the
// directory alone: MASP never reads a folder the project does not own.
export function projectDirs(dir: string): string[] {
  const out: string[] = []
  for (let at = resolve(dir); ; at = dirname(at)) {
    out.push(at)
    if (existsSync(join(at, ".git"))) return out
    if (dirname(at) === at) return [resolve(dir)]
  }
}

// Every file under a folder, as paths relative to it. A link is never followed, so a folder cannot reach outside itself.
function walk(root: string, depth = 0, prefix = ""): string[] {
  if (depth > MAX_DEPTH) return []
  const out: string[] = []
  let names: string[]
  try { names = readdirSync(join(root, prefix)).sort() } catch { return [] }
  for (const name of names) {
    if (SKIP.has(name)) continue
    const rel = prefix ? `${prefix}/${name}` : name
    let stat
    try { stat = lstatSync(join(root, rel)) } catch { continue }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) out.push(...walk(root, depth + 1, rel))
    else if (stat.isFile()) out.push(rel)
  }
  return out
}

function readText(file: string): string | undefined {
  try {
    if (lstatSync(file).size > MAX_BYTES) return undefined
    return readFileSync(file, "utf8")
  } catch { return undefined }
}

function readRules(root: string, scope: LibraryScope, read: LibraryRead, taken: Map<string, FoundRule>): void {
  if (!existsSync(root)) return
  for (const rel of walk(root)) {
    if (!/\.md$/i.test(rel)) continue
    const source = slash(join(root, rel))
    const path = rel.replace(/\.md$/i, "")
    if (!ENTRY_PATH.test(path)) { read.skipped.push({ source, reason: "a rule's path is lowercase letters, digits, dots and hyphens, joined by `/`" }); continue }
    const text = readText(join(root, rel))
    if (text === undefined) { read.skipped.push({ source, reason: "the file could not be read" }); continue }
    const sha256 = sha(text.replace(/\r\n?/g, "\n"))
    const first = taken.get(`${scope}:${path}`)
    if (first) {
      if (first.sha256 === sha256) first.sources.push(source)
      else read.skipped.push({ source, reason: `a nearer folder has another rule at the same place: ${first.sources[0]}` })
      continue
    }
    const rule: FoundRule = { kind: "rule", scope, path, sources: [source], sha256, text }
    taken.set(`${scope}:${path}`, rule)
    read.entries.push(rule)
  }
}

function readSkills(root: string, scope: LibraryScope, read: LibraryRead, taken: Map<string, FoundSkill>): void {
  if (!existsSync(root)) return
  const all = walk(root)
  for (const main of all.filter((rel) => /(^|\/)SKILL\.md$/.test(rel))) {
    const dir = main === "SKILL.md" ? "" : main.slice(0, -"/SKILL.md".length)
    const source = slash(join(root, dir))
    const text = readText(join(root, main))
    if (text === undefined) { read.skipped.push({ source, reason: "its SKILL.md could not be read" }); continue }
    if (!joinsRegistry(text)) continue
    if (text.length > REGISTRY_LIMITS.skillChars) { read.skipped.push({ source, reason: `its SKILL.md is over ${REGISTRY_LIMITS.skillChars} characters` }); continue }
    const name = /^name:[ \t]*["']?([a-z0-9][a-z0-9-]{0,63})["']?[ \t]*$/m.exec(text.replace(/\r\n?/g, "\n").split("\n---")[0] ?? "")?.[1]
    if (!name) { read.skipped.push({ source, reason: "its SKILL.md has no `name` a host accepts" }); continue }
    const inside = all.filter((rel) => rel !== main && (dir ? rel.startsWith(`${dir}/`) : true) && !all.some((other) => other !== main && /(^|\/)SKILL\.md$/.test(other) && other.startsWith(dir ? `${dir}/` : "") && rel.startsWith(other.slice(0, -"SKILL.md".length))))
    const files: LibraryFile[] = []
    for (const rel of inside.slice(0, MAX_FILES)) {
      const path = dir ? rel.slice(dir.length + 1) : rel
      const full = join(root, rel)
      let size = 0
      try { size = lstatSync(full).size } catch { continue }
      if (/\.md$/i.test(path)) {
        const body = readText(full)
        if (body !== undefined && body.length <= REGISTRY_LIMITS.skillChars) { files.push({ path, sha256: sha(body.replace(/\r\n?/g, "\n")), size, text: body }); continue }
      }
      let sha256 = ""
      try { if (size <= MAX_BYTES) sha256 = sha(readFileSync(full)) } catch { /* listed with its size alone */ }
      files.push({ path, sha256, size })
    }
    if (inside.length > MAX_FILES) read.skipped.push({ source, reason: `it has more than ${MAX_FILES} files; the rest are not listed` })
    const sha256 = sha([sha(text.replace(/\r\n?/g, "\n")), ...files.map((f) => `${f.path}:${f.sha256}`)].join("\n"))
    const first = taken.get(`${scope}:${name}`)
    if (first) {
      if (first.sha256 === sha256) first.sources.push(source)
      else read.skipped.push({ source, reason: `another folder has a different skill of the same name, read first: ${first.sources[0]}` })
      continue
    }
    const skill: FoundSkill = { kind: "skill", scope, name, sources: [source], sha256, text, files }
    taken.set(`${scope}:${name}`, skill)
    read.entries.push(skill)
  }
}

// Everything one Agent's host can read, each entry once however many folders hold it (§9.1). In a project the nearest
// folder wins; an identical copy elsewhere is one more source of the same entry, and a different text at the same place
// is reported, never mixed in.
export function readLibrary(options: { dir: string; home: string }): LibraryRead {
  const read: LibraryRead = { entries: [], skipped: [] }
  const rules = new Map<string, FoundRule>(), skills = new Map<string, FoundSkill>()
  const home = resolve(options.home)
  const project = projectDirs(options.dir).filter((dir) => dir !== home)
  for (const dir of project) {
    readRules(join(dir, RULES_ROOT), "space", read, rules)
    for (const root of PROJECT_SKILL_ROOTS) readSkills(join(dir, root), "space", read, skills)
  }
  readRules(join(home, RULES_ROOT), "all", read, rules)
  for (const root of USER_SKILL_ROOTS) readSkills(join(home, root), "all", read, skills)
  return read
}

// LLD 17 §4.4: what the same folders look like without a file being read: every path with its size and its time of
// change. Two equal stamps mean nothing was written, changed, added or removed between them.
export function libraryStamp(options: { dir: string; home: string }): string {
  const home = resolve(options.home)
  const roots = [
    ...projectDirs(options.dir).filter((dir) => dir !== home).flatMap((dir) => [join(dir, RULES_ROOT), ...PROJECT_SKILL_ROOTS.map((root) => join(dir, root))]),
    join(home, RULES_ROOT), ...USER_SKILL_ROOTS.map((root) => join(home, root)),
  ]
  const hash = createHash("sha256")
  for (const root of roots) for (const rel of walk(root)) {
    try { const stat = lstatSync(join(root, rel)); hash.update(`${slash(join(root, rel))}\n${stat.size}\n${stat.mtimeMs}\n`) } catch { /* gone meanwhile: the next stamp differs */ }
  }
  return hash.digest("hex")
}

// What the folder watch remembers of one Agent's folders: their last stamp, since when they have had it, and the stamp
// that was last catalogued.
export type WatchedFolders = { stamp: string; since: number; sent?: string }

// The folder watch's decision (§4.4, §9.5): folders are catalogued once they have been quiet for two seconds and are
// not as they were when last catalogued. Folders seen for the first time are catalogued once, the same way. Pure.
export function planWatch(prev: WatchedFolders | undefined, stamp: string, now: number, quietMs = 2_000): { next: WatchedFolders; send: boolean } {
  if (!prev || prev.stamp !== stamp) return { next: { stamp, since: now, ...(prev?.sent !== undefined ? { sent: prev.sent } : {}) }, send: false }
  return { next: prev, send: prev.sent !== stamp && now - prev.since >= quietMs }
}

// What MainSpace is told first: one line per entry, so a start with nothing new costs one small request (§9.1).
export function manifestOf(read: LibraryRead): ManifestEntry[] {
  return read.entries.map((e) => ({ kind: e.kind, scope: e.scope, key: e.kind === "rule" ? e.path : e.name, sha256: e.sha256, sources: e.sources.slice(0, 20) }))
}
