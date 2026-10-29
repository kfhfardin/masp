// Gates T1, T4, T6, T8 (HLD §17.1) against TESTING.md and the files on disk.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, relative, sep } from "node:path"

const root = process.cwd()
const registry = readFileSync(join(root, "TESTING.md"), "utf8")
/** @type {string[]} */
const failures = []

/**
 * @param {string} dir
 * @param {string[]} [out]
 * @returns {string[]}
 */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

/** @param {string} p */
const rel = (p) => relative(root, p).split(sep).join("/")

// A package is any directory under packages/ (one level or packages/adapters/<platform>) holding a package.json.
function packageDirs() {
  /** @type {string[]} */
  const out = []
  const visit = (/** @type {string} */ dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (!statSync(p).isDirectory() || name === "node_modules") continue
      if (existsSync(join(p, "package.json"))) out.push(p)
      else visit(p)
    }
  }
  visit(join(root, "packages"))
  return out
}
const packages = packageDirs()

// T1: nothing test-related under any src/
for (const pkg of packages) {
  const src = join(pkg, "src")
  for (const f of walk(src)) {
    const r = rel(f)
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(r)) failures.push(`T1: test file under src: ${r}`)
    if (/\.[cm]?[jt]sx?$/.test(r) && /from\s+["']vitest["']/.test(readFileSync(f, "utf8"))) {
      failures.push(`T1: test framework import under src: ${r}`)
    }
  }
}

// T4: every unit test file is registered
for (const pkg of packages) {
  for (const f of walk(join(pkg, "test"))) {
    const r = rel(f)
    if (!/\.test\.ts$/.test(r)) continue
    if (!registry.includes(`| ${r} |`)) failures.push(`T4: unit test not in TESTING.md: ${r}`)
  }
}

// T6: every integration test file has a well-formed, approved row in the integration table.
// A row is: | id | file | exercises | why | proves | status | approved by / date |  (7 cells, one per line)
const lines = registry.split("\n")
const intHeader = lines.findIndex((l) => l.startsWith("| id | file | exercises |"))
if (intHeader < 0) failures.push("T6: integration table header not found in TESTING.md")
const intRows = intHeader < 0 ? [] : lines.slice(intHeader + 2).filter((l) => l.startsWith("| I"))
for (const row of intRows) {
  const cells = row.split("|").slice(1, -1).map((c) => c.trim())
  if (cells.length !== 7) failures.push(`T6: malformed integration row (${cells.length} cells): ${row.slice(0, 80)}`)
}
for (const f of walk(join(root, "test-integration"))) {
  const r = rel(f)
  if (!/\.test\.ts$/.test(r)) continue
  const row = intRows.find((line) => line.split("|")[2]?.trim() === r)
  if (!row) failures.push(`T6: integration test not in the TESTING.md integration table: ${r}`)
  else if (row.split("|")[6]?.trim() !== "approved") failures.push(`T6: integration test not approved: ${r}`)
}
if (lines[0] !== "# MASP test registry") failures.push("T7: TESTING.md must start with its title (file looks corrupted)")

// T8: every package and every src/ subdirectory has an AGENTS.md
for (const base of packages) {
  if (!existsSync(join(base, "AGENTS.md"))) failures.push(`T8: missing ${rel(join(base, "AGENTS.md"))}`)
  const src = join(base, "src")
  if (!existsSync(src)) continue
  for (const name of readdirSync(src)) {
    const d = join(src, name)
    if (statSync(d).isDirectory() && !existsSync(join(d, "AGENTS.md"))) {
      failures.push(`T8: missing ${rel(join(d, "AGENTS.md"))}`)
    }
  }
}

if (failures.length) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log("test:registry ok")
