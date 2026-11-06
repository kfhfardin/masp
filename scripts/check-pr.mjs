// Pull request gates that need the change itself, not just the tree: the title tags and rule T7 (TESTING.md changes
// with any source or test change). CI passes PR_TITLE and BASE_REF; run locally with the same variables.
import { execFileSync } from "node:child_process"

const AREAS = ["Server", "Installer", "Relay", "Consent", "Rooms", "Discovery", "Dispatch", "Notify", "Security", "Tests", "Docs", "CI", "Release", "Deploy", "Hosts", "Design", "Chore"]
const HOSTS = ["OpenCode", "ClaudeCode", "Codex", "general-adapter"]
/** @type {string[]} */
const failures = []

const title = process.env.PR_TITLE ?? ""
const tags = /^((?:\[[^\][]+\])+) +\S/.exec(title)?.[1]?.slice(1, -1).split("][")
if (!tags) failures.push(`Title must start with [Area] or [Area][Host] and a summary, e.g. "[Installer][general-adapter] Back up only state". Got: "${title}"`)
else {
  const area = tags[0] ?? ""
  if (!AREAS.includes(area)) failures.push(`First tag must be an area: ${AREAS.join(", ")}. Got: [${area}]`)
  for (const tag of tags.slice(1)) if (!AREAS.includes(tag) && !HOSTS.includes(tag)) failures.push(`Unknown tag [${tag}]. Hosts: ${HOSTS.join(", ")}; areas: ${AREAS.join(", ")}`)
}

const base = process.env.BASE_REF ?? "origin/main", head = process.env.HEAD_REF ?? "HEAD"
const changed = execFileSync("git", ["diff", "--name-only", `${base}...${head}`], { encoding: "utf8" }).split("\n").filter(Boolean)
const needsRegistry = changed.filter(f => /^packages\/.*\/src\//.test(f) || /^packages\/.*\/test\//.test(f) || f.startsWith("test-integration/"))
if (needsRegistry.length && !changed.includes("TESTING.md")) failures.push(`T7: TESTING.md must change with source or tests. Changed: ${needsRegistry.slice(0, 5).join(", ")}${needsRegistry.length > 5 ? ", …" : ""}`)

if (failures.length) { for (const f of failures) console.error(`check-pr: ${f}`); process.exit(1) }
console.log(`check-pr ok (${changed.length} files changed)`)
