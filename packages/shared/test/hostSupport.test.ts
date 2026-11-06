import { expect, it } from "vitest"
import { CODEX_LATEST_TESTED, HOST_SUPPORT, codexAccepted, hostSupport } from "../src/hosts.js"

it("accepts every host version from its floor on, marks the verified ones and refuses older or unreadable ones", () => {
  for (const [platform, policy] of Object.entries(HOST_SUPPORT) as [keyof typeof HOST_SUPPORT, (typeof HOST_SUPPORT)[keyof typeof HOST_SUPPORT]][]) {
    for (const version of policy.tested) expect(hostSupport(platform, version), `${platform} ${version}`).toBe("tested")
    expect(hostSupport(platform, policy.minimum), `${platform} floor`).not.toBe("unsupported")
  }
  // Newer within any ceiling, including a prerelease: accepted, as untested. OpenCode and Claude Code have no ceiling.
  for (const [platform, version] of [["opencode", "2.2.6"], ["opencode", "3.0.0"], ["opencode", "2.3.0-beta.1"], ["claude-code", "2.1.330"], ["claude-code", "3.0.0"], ["codex", "0.170.2"], ["codex", "0.999.0-alpha.1"]] as const) {
    expect(hostSupport(platform, version), `${platform} ${version}`).toBe("untested")
  }
  // Older than the floor: refused.
  for (const [platform, version] of [["opencode", "2.0.28"], ["claude-code", "2.1.300"], ["codex", "0.164.9"], ["codex", "0.164.0-alpha.9"]] as const) {
    expect(hostSupport(platform, version), `${platform} ${version}`).toBe("unsupported")
  }
  // Not a version: unknown, and refused for Codex calls.
  for (const version of [undefined, "", "latest", "0.166", "codex-cli 0.166.0"]) expect(hostSupport("codex", version), String(version)).toBe("unknown")
  expect(codexAccepted("0.166.0-alpha.5.1")).toBe(true)
  expect(codexAccepted("0.170.0")).toBe(true)
  expect(codexAccepted("0.164.0")).toBe(false)
  expect(codexAccepted("latest")).toBe(false)
  expect(CODEX_LATEST_TESTED).toBe(HOST_SUPPORT.codex.tested[HOST_SUPPORT.codex.tested.length - 1])
})

it("refuses a Codex engine of a newer major than any tested one, and only Codex has that ceiling", () => {
  // The ceiling is the major of the newest tested engine, so verifying a new engine (adding it to `tested`) lifts it.
  const ceiling = HOST_SUPPORT.codex.maximumMajor!
  expect(ceiling).toBe(Math.max(...HOST_SUPPORT.codex.tested.map(v => Number(v.split(".")[0]))))
  for (const version of [`${ceiling + 1}.0.0`, `${ceiling + 1}.0.0-beta.1`, `${ceiling + 2}.3.4`]) {
    expect(hostSupport("codex", version), version).toBe("beyond")
    expect(codexAccepted(version), version).toBe(false)
  }
  // The same major, a newer minor: accepted as untested.
  expect(hostSupport("codex", `${ceiling}.999.0`)).toBe("untested")
  expect(codexAccepted(`${ceiling}.999.0`)).toBe(true)
  // OpenCode and Claude Code bind callers without request metadata: a newer major stays accepted.
  expect(HOST_SUPPORT.opencode.maximumMajor).toBeUndefined()
  expect(HOST_SUPPORT["claude-code"].maximumMajor).toBeUndefined()
  expect(hostSupport("opencode", "9.0.0")).toBe("untested")
  expect(hostSupport("claude-code", "9.0.0")).toBe("untested")
})
