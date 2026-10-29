// Gate T3: about one unit test file per 200 lines of real code. Fails above 1/100, warns below 1/400.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, relative, sep } from "node:path"

const root = process.cwd()
let failed = false

/**
 * @param {string} dir
 * @param {string[]} [out]
 * @returns {string[]}
 */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

/** @param {string} file */
function realLines(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => {
      const t = l.trim()
      return t !== "" && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*")
    }).length
}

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

console.log("package              lines  tests  lines/test")
for (const dir of packageDirs()) {
  const pkg = relative(join(root, "packages"), dir).split(sep).join("/")
  const src = walk(join(dir, "src")).filter((f) => /\.ts$/.test(f) && !/\.d\.ts$/.test(f))
  const lines = src.reduce((n, f) => n + realLines(f), 0)
  const tests = walk(join(dir, "test")).filter((f) => /\.test\.ts$/.test(f)).length
  const ratio = tests === 0 ? Infinity : lines / tests
  let note = ""
  if (tests > 0 && ratio < 100) {
    note = "  FAIL: more than one test per 100 lines"
    failed = true
  } else if (lines > 400 && ratio > 400) {
    note = "  warn: fewer than one test per 400 lines"
  }
  console.log(`${pkg.padEnd(20)} ${String(lines).padStart(5)}  ${String(tests).padStart(5)}  ${tests ? ratio.toFixed(0).padStart(10) : "n/a".padStart(10)}${note}`)
}
process.exit(failed ? 1 : 0)
