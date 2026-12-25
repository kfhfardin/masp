import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { libraryStamp } from "../src/library.js"

// LLD 17 §4.4: the folder watch reads no file to know whether one changed.
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const put = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file }

it("changes when a rule or skill file is written, changed or removed, in the project or the user's folders, and for nothing else", () => {
  const root = mkdtempSync(join(tmpdir(), "masp-stamp-"))
  roots.push(root)
  const repo = join(root, "repo"), home = join(root, "home")
  mkdirSync(join(repo, ".git"), { recursive: true })
  mkdirSync(home, { recursive: true })
  const stamp = () => libraryStamp({ dir: join(repo, "src"), home })
  mkdirSync(join(repo, "src"), { recursive: true })
  const empty = stamp()
  expect(stamp()).toBe(empty)

  const rule = put(repo, ".agents/rules/build/lint.md", "Lint first.")
  const one = stamp()
  expect(one).not.toBe(empty)
  // A file of the project that is neither a rule nor in a skill folder says nothing.
  put(repo, "src/index.ts", "export {}")
  put(repo, "README.md", "# Repo")
  expect(stamp()).toBe(one)

  // The same size at another time is a change; so is a reference file of a skill, and a skill of the user.
  utimesSync(rule, new Date(2_000_000_000_000), new Date(2_000_000_000_000))
  const two = stamp()
  expect(two).not.toBe(one)
  put(repo, ".claude/skills/release/SKILL.md", "---\nname: release\n---\nText.")
  const three = stamp()
  put(repo, ".claude/skills/release/reference/steps.md", "Steps.")
  const four = stamp()
  put(home, ".codex/skills/mine/SKILL.md", "---\nname: mine\n---\nText.")
  const five = stamp()
  expect(new Set([two, three, four, five]).size).toBe(4)

  rmSync(join(repo, ".claude/skills/release"), { recursive: true })
  rmSync(join(home, ".codex"), { recursive: true })
  expect(stamp()).toBe(two)
})
