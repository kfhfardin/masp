import type { Platform } from "./register.js"

// Which host versions MASP works with. The README and DEPLOY.md list these builds; keep them in step.
// Hosts update often and every MASP user runs their own builds, so support is a floor
// per host, not one exact pin and not a ceiling: any version from the floor on is accepted, including a newer major or a
// prerelease. `tested` lists the versions verified end to end; a newer one is accepted as "untested". Safety does not rest
// on the version number: OpenCode binds callers in process, Claude Code through its PreToolUse hook, and Codex through the
// reserved per-call MCP metadata, whose shape is checked on every call and fails closed if an engine changes it.
export const HOST_SUPPORT: Record<Platform, { minimum: string; tested: readonly string[] }> = {
  opencode: { minimum: "2.2.0", tested: ["2.2.0", "2.2.5"] },
  "claude-code": { minimum: "2.1.316", tested: ["2.1.316", "2.1.318"] },
  codex: { minimum: "0.165.0", tested: ["0.165.0-alpha.1.2", "0.166.0-alpha.5.1", "0.166.0"] },
}

// "tested": verified; "untested": from the floor on, accepted; "unsupported": older than the floor, refused; "unknown":
// not a version at all (missing, or not major.minor.patch with an optional prerelease), refused.
export type HostSupport = "tested" | "untested" | "unsupported" | "unknown"

const parse = (version: string): [number, number, number] | undefined => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}

export function hostSupport(platform: Platform, version: string | undefined): HostSupport {
  const policy = HOST_SUPPORT[platform]
  const actual = version ? parse(version) : undefined
  if (!version || !actual) return "unknown"
  if (policy.tested.includes(version.trim())) return "tested"
  const floor = parse(policy.minimum)!
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > floor[i]!) return "untested"
    if (actual[i]! < floor[i]!) return "unsupported"
  }
  return "untested"
}

export const latestTested = (platform: Platform): string => HOST_SUPPORT[platform].tested[HOST_SUPPORT[platform].tested.length - 1]!

// Codex names used by the Codex adapter: accepted means tested or untested.
export const CODEX_LATEST_TESTED = latestTested("codex")
export const codexAccepted = (version: string | undefined): boolean => ["tested", "untested"].includes(hostSupport("codex", version))
