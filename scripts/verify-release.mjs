import { readFileSync } from "node:fs"

const server = JSON.parse(readFileSync("packages/mainspace/package.json", "utf8"))
const adapter = JSON.parse(readFileSync("packages/adapter/package.json", "utf8"))
const tag = process.env.GITHUB_REF_NAME
if (!tag || tag !== `v${server.version}` || adapter.version !== server.version) throw new Error("Tag and both publishable package versions must match")
for (const platform of ["opencode", "claude-code", "codex"]) {
  const pkg = JSON.parse(readFileSync(`packages/adapters/${platform}/package.json`, "utf8"))
  if (pkg.private !== true) throw new Error("Host adapter workspaces must remain private")
}
const registry = readFileSync("TESTING.md", "utf8")
for (const id of ["I36", "I38", "I39", "M6", "I40", "I41", "M7", "I44", "I45", "I46", "M10"]) {
  const row = registry.split("\n").find(line => line.startsWith(`| ${id} |`))
  if (!row?.split("|")[6]?.trim().startsWith("approved")) throw new Error(`${id} requires approval before a consolidated release`)
}
if (!registry.includes("Universal adapter release acceptance: passed")) throw new Error("Record completed universal adapter integration and manual acceptance before publication")
if (!registry.includes("Codex release acceptance: passed")) throw new Error("Record completed Codex native-host and human acceptance before publication")
if (!registry.includes("LLD 09 release acceptance: passed")) throw new Error("Record completed LLD 09 integration on all three harnesses and M10 before publication")
console.log(`Release ${tag}: paired packages and acceptance verified`)
