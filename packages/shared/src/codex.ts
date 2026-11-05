// Which Codex engines MASP works with. Codex updates often and every MASP user runs their own build, so support is a
// floor, not one exact pin: any engine from CODEX_MINIMUM on is accepted. Safety does not rest on the version number. Each
// tool call is bound to its thread only through the reserved MCP call metadata (`threadId`, `callId` and the
// `x-codex-turn-metadata` object), whose shape is checked on every call and fails closed if a future engine changes it.
// CODEX_TESTED lists the engines verified end to end (integration tests and, for new ones, a review of the metadata code
// in the Codex source); the newest is the one CI runs.
export const CODEX_MINIMUM = "0.165.0"
export const CODEX_TESTED = ["0.165.0-alpha.1.2", "0.166.0-alpha.5.1"] as const
export const CODEX_LATEST_TESTED: string = CODEX_TESTED[CODEX_TESTED.length - 1]!

export type CodexSupport = "tested" | "untested" | "unsupported"

const parse = (version: string): [number, number, number] | undefined => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}

// "tested": verified; "untested": newer than the floor but not yet verified, accepted; "unsupported": older than the
// floor or not a version at all, refused.
export function codexSupport(version: string | undefined): CodexSupport {
  if (!version) return "unsupported"
  if ((CODEX_TESTED as readonly string[]).includes(version.trim())) return "tested"
  const actual = parse(version), floor = parse(CODEX_MINIMUM)!
  if (!actual) return "unsupported"
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > floor[i]!) return "untested"
    if (actual[i]! < floor[i]!) return "unsupported"
  }
  return "untested"
}
