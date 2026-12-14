// One clean install of the workspace: `npm run setup`.
//
// npm 10 and 11 ignore `gypfile: false` when they install from a lockfile, so `npm ci` tries to compile better-sqlite3
// from source (and fails on Windows without Visual Studio), although better-sqlite3 13 ships native builds for every
// platform MASP supports and needs no build. So: install exactly the lockfile with no dependency scripts, then run the
// scripts the lockfile says a package really has (esbuild, the OpenCode CLI the harness uses), then prove SQLite opens.
import { execSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"

/** @param {string} command */
const run = (command) => execSync(command, { stdio: "inherit" })

run("npm ci --ignore-scripts --no-audit --no-fund")

// The packages whose own package.json declares an install script. The lockfile's hasInstallScript is not used: npm sets
// it for any package with a binding.gyp, gypfile: false or not.
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"))
/** @param {string} path */
const scripted = (path) => {
  try { const { scripts = {} } = JSON.parse(readFileSync(`${path}/package.json`, "utf8")); return Boolean(scripts.preinstall || scripts.install || scripts.postinstall) } catch { return false }
}
const names = [...new Set(Object.keys(lock.packages)
  .filter((path) => path.startsWith("node_modules/") && existsSync(path) && scripted(path))
  .map((path) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length)))].sort()
if (names.length > 0) run(`npm rebuild ${names.join(" ")}`)

const require = createRequire(new URL("../packages/mainspace/package.json", import.meta.url))
const Database = require("better-sqlite3")
const row = /** @type {{ v: string }} */ (new Database(":memory:").prepare("select sqlite_version() as v").get())
const version = row.v
console.log(`setup: ${names.length} package(s) rebuilt (${names.join(", ") || "none"}); better-sqlite3 opens SQLite ${version}`)
