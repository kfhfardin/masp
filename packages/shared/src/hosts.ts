import type { Platform } from "./register.js"

// Which host versions MASP works with. The README and DEPLOY.md list these builds; keep them in step.
// Hosts update often and every MASP user runs their own builds, so support is a floor per host, not one exact pin: any
// version from the floor on is accepted, including a prerelease. `tested` lists the versions verified end to end; a newer
// one is accepted as "untested", and `doctor` names it. OpenCode binds callers in process and Claude Code through its
// PreToolUse hook, so neither has a ceiling. Codex is bound through the reserved per-call MCP metadata, whose shape is
// checked on every call and fails closed if an engine changes it; a shape check cannot see a future engine that keeps the
// shape but lets the model write it, so Codex also has a ceiling, `maximumMajor`: the major of its newest tested engine. A
// newer major is "beyond", refused for calls and reported `incompatible` by setup and doctor. To lift it, verify the new
// engine end to end and add it to `tested`; the ceiling follows the newest tested major.
const parse = (version: string): [number, number, number] | undefined => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}
const newestMajor = (tested: readonly string[]): number => Math.max(...tested.map(version => parse(version)![0]))

const CODEX_TESTED = ["0.165.0-alpha.1.2", "0.166.0-alpha.5.1", "0.166.0", "0.177.1"] as const
export const HOST_SUPPORT: Record<Platform, { minimum: string; tested: readonly string[]; maximumMajor?: number }> = {
  opencode: { minimum: "2.2.0", tested: ["2.2.0", "2.2.5"] },
  "claude-code": { minimum: "2.1.316", tested: ["2.1.316", "2.1.318"] },
  codex: { minimum: "0.165.0", tested: CODEX_TESTED, maximumMajor: newestMajor(CODEX_TESTED) },
}

// "tested": verified; "untested": from the floor on and within any ceiling, accepted; "beyond": a newer major than the
// host's ceiling, refused; "unsupported": older than the floor, refused; "unknown": not a version at all (missing, or
// not major.minor.patch with an optional prerelease), refused.
export type HostSupport = "tested" | "untested" | "beyond" | "unsupported" | "unknown"

export function hostSupport(platform: Platform, version: string | undefined): HostSupport {
  const policy = HOST_SUPPORT[platform]
  const actual = version ? parse(version) : undefined
  if (!version || !actual) return "unknown"
  if (policy.tested.includes(version.trim())) return "tested"
  if (policy.maximumMajor !== undefined && actual[0] > policy.maximumMajor) return "beyond"
  const floor = parse(policy.minimum)!
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > floor[i]!) return "untested"
    if (actual[i]! < floor[i]!) return "unsupported"
  }
  return "untested"
}

export const latestTested = (platform: Platform): string => HOST_SUPPORT[platform].tested[HOST_SUPPORT[platform].tested.length - 1]!

// Codex names used by the Codex adapter: accepted means tested or untested; "beyond" is refused.
export const CODEX_LATEST_TESTED = latestTested("codex")
export const codexAccepted = (version: string | undefined): boolean => ["tested", "untested"].includes(hostSupport("codex", version))
