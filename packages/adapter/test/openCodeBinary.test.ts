import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { openCodeBinary } from "../src/hosts/opencode.js"

// The OpenCode desktop app ships `opencode-cli.exe` under %APPDATA%\ai.opencode.desktop\cli\<version>, not on PATH.
// Setup and the Port worker find it the same way, newest version first (2026-12-17: Port jobs failed without it).
it("openCodeBinary: an explicit path first, else the desktop app's newest command line on Windows, else nothing", () => {
  const appdata = mkdtempSync(join(tmpdir(), "masp-oc-"))
  // PATH is the process's own (the workspace has an `opencode` of its own on it): empty it for the test.
  const path = process.env.PATH
  process.env.PATH = ""
  try {
    const env = { APPDATA: appdata, PATH: "" }
    expect(openCodeBinary(env, "win32")).toBeUndefined()
    for (const v of ["2.2.9-x64", "2.10.0-x64", "2.3.0-x64"]) {
      mkdirSync(join(appdata, "ai.opencode.desktop", "cli", v), { recursive: true })
      writeFileSync(join(appdata, "ai.opencode.desktop", "cli", v, "opencode-cli.exe"), "")
    }
    expect(openCodeBinary(env, "win32")).toBe(join(appdata, "ai.opencode.desktop", "cli", "2.10.0-x64", "opencode-cli.exe"))
    expect(openCodeBinary(env, "linux")).toBeUndefined()
    const explicit = join(appdata, "ai.opencode.desktop", "cli", "2.2.9-x64", "opencode-cli.exe")
    expect(openCodeBinary(env, "win32", explicit)).toBe(explicit)
  } finally { process.env.PATH = path; rmSync(appdata, { recursive: true, force: true }) }
})
