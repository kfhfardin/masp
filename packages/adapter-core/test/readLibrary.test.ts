import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { manifestOf, projectDirs, readLibrary } from "../src/library.js"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function tree(files: Record<string, string>): { home: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), "masp-lib-"))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  mkdirSync(join(root, "repo", ".git"), { recursive: true })
  mkdirSync(join(root, "home"), { recursive: true })
  return { home: join(root, "home"), repo: join(root, "repo") }
}
const skill = (name: string, body = "Text.") => `---\nname: ${name}\ndescription: About ${name}.\nmasp: {}\n---\n${body}\n`
const rule = (text: string) => `---\ntitle: A rule\nwhen: always\n---\n${text}\n`

it("finds a project's rules and skills from the Agent's directory up to the repository root, and the user's own", () => {
  const { home, repo } = tree({
    "repo/.agents/rules/release/owner-authorizes.md": rule("Ask the owner."),
    "repo/packages/web/.agents/rules/web/no-inline-styles.md": rule("No inline styles."),
    "repo/.claude/skills/release-npm/SKILL.md": skill("release-npm"),
    "repo/.claude/skills/release-npm/references/checklist.md": "# Checklist\n",
    "repo/.claude/skills/release-npm/scripts/pack.sh": "npm pack\n",
    "repo/.opencode/skills/deploy/SKILL.md": skill("deploy"),
    "home/.agents/rules/secrets/never-in-messages.md": rule("Never."),
    "home/.config/opencode/skills/notes/SKILL.md": skill("notes"),
    // Skills that did not join: no `masp` block, or the word only in the text. They stay their host's own (D23).
    "home/.claude/skills/own/SKILL.md": "---\nname: own\ndescription: Not shared.\n---\nText.\n",
    "repo/.agents/skills/says-masp/SKILL.md": "---\nname: says-masp\ndescription: Not shared.\n---\nmasp: {}\n",
    "outside/.agents/rules/not/mine.md": rule("Above the repository."),
  })
  const read = readLibrary({ dir: join(repo, "packages", "web"), home })
  expect(read.entries.map((e) => [e.kind, e.scope, e.kind === "rule" ? e.path : e.name])).toEqual([
    ["rule", "space", "web/no-inline-styles"], ["rule", "space", "release/owner-authorizes"], ["skill", "space", "release-npm"], ["skill", "space", "deploy"],
    ["rule", "all", "secrets/never-in-messages"], ["skill", "all", "notes"],
  ])
  const release = read.entries.find((e) => e.kind === "skill" && e.name === "release-npm")!
  expect(release.kind === "skill" && release.files.map((f) => [f.path, f.text !== undefined])).toEqual([["references/checklist.md", true], ["scripts/pack.sh", false]])
  expect(manifestOf(read)).toHaveLength(6)
  expect(manifestOf(read)[0]).toEqual({ kind: "rule", scope: "space", key: "web/no-inline-styles", sha256: expect.stringMatching(/^[0-9a-f]{64}$/), sources: [expect.stringContaining("no-inline-styles.md")] })
  expect(read.skipped).toEqual([])
})

it("counts one entry however many folders hold it, and reports a different text at the same place", () => {
  const { home, repo } = tree({
    "repo/.claude/skills/deploy/SKILL.md": skill("deploy"),
    "repo/.agents/skills/deploy/SKILL.md": skill("deploy").replace(/\n/g, "\r\n"),
    "repo/.codex/skills/deploy-old/SKILL.md": skill("deploy", "An older text."),
    "repo/.agents/rules/a/b.md": rule("One."),
    "repo/sub/.agents/rules/a/b.md": rule("Another."),
  })
  const read = readLibrary({ dir: join(repo, "sub"), home })
  const deploy = read.entries.find((e) => e.kind === "skill")!
  expect(deploy.sources.map((s) => s.split("/repo/")[1])).toEqual([".claude/skills/deploy", ".agents/skills/deploy"])
  expect(read.entries.filter((e) => e.kind === "rule").map((e) => e.text)).toEqual([rule("Another.")])
  expect(read.skipped.map((s) => s.reason.split(":")[0])).toEqual(["a nearer folder has another rule at the same place", "another folder has a different skill of the same name, read first"])
})

it("leaves out what it cannot take, with the reason, and never follows a link out of a folder", () => {
  const { home, repo } = tree({
    "repo/.agents/rules/Release/Owner.md": rule("Bad path."),
    "repo/.agents/skills/nameless/SKILL.md": "---\ndescription: no name\nmasp: {}\n---\nText.\n",
    "repo/.agents/skills/huge/SKILL.md": skill("huge", "x".repeat(200_001)),
    "repo/.agents/skills/ok/SKILL.md": skill("ok"),
    "repo/.agents/skills/ok/node_modules/pkg/readme.md": "skipped",
    "secret/id.md": "not for MASP",
  })
  try { symlinkSync(join(dirname(repo), "secret"), join(repo, ".agents", "skills", "ok", "linked"), "junction") } catch { /* no link on this system: the rest still holds */ }
  const read = readLibrary({ dir: repo, home })
  expect(read.entries.map((e) => (e.kind === "skill" ? [e.name, e.files.map((f) => f.path)] : e.path))).toEqual([["ok", []]])
  expect(read.skipped.map((s) => s.reason)).toEqual([
    "a rule's path is lowercase letters, digits, dots and hyphens, joined by `/`", "its SKILL.md is over 200000 characters", "its SKILL.md has no `name` a host accepts",
  ])
})

it("reads only the directory itself when it is in no repository", () => {
  const { home } = tree({ "plain/work/.agents/rules/a/b.md": rule("Here."), "plain/.agents/rules/c/d.md": rule("Above.") })
  const work = join(dirname(home), "plain", "work")
  expect(projectDirs(work)).toEqual([work])
  expect(readLibrary({ dir: work, home }).entries.map((e) => (e.kind === "rule" ? e.path : e.name))).toEqual(["a/b"])
})
