import { describe, expect, it } from "vitest"
import { isDowngrade, planHost } from "../src/install/policy.js"

describe("planHost", () => {
  it("configures every host from its floor on, including a prerelease and (except past Codex's ceiling) a newer major, and never an older or unreadable one", () => {
    expect(planHost({ detected: true, active: false }, "opencode", false, false)).toBe("version_unknown")
    expect(planHost({ detected: true, version: "2.0.28", active: true }, "opencode", false, false)).toBe("incompatible")
    expect(planHost({ detected: true, version: "3.0.0", active: true }, "opencode", false, false)).toBe("ready_to_configure")
    expect(planHost({ detected: true, version: "2.2.6-beta.1", active: true }, "opencode", false, false)).toBe("ready_to_configure")
    expect(planHost({ detected: true, version: "2.1.318", active: false }, "claude-code", false, false)).toBe("configured_pending_activation")
    expect(planHost({ detected: true, version: "3.0.0", active: false }, "claude-code", false, false)).toBe("configured_pending_activation")
    expect(planHost({ detected: true, version: "2.1.300", active: false }, "claude-code", false, false)).toBe("incompatible")
    expect(planHost({ detected: true, version: "0.166.0-alpha.5.1", active: false }, "codex", false, false)).toBe("configured_pending_activation")
    expect(planHost({ detected: true, version: "0.164.0", active: false }, "codex", false, false)).toBe("incompatible")
    // a Codex engine of a newer major than any tested one is past the ceiling: named, not configured
    expect(planHost({ detected: true, version: "1.0.0", active: false }, "codex", false, false)).toBe("incompatible")
    expect(planHost({ detected: true, version: "0.999.0", active: false }, "codex", false, false)).toBe("configured_pending_activation")
    expect(planHost({ detected: true, version: "not-a-version", active: false }, "codex", false, false)).toBe("version_unknown")
  })
  it("respects an exclusion and user drift rather than repairing them on a timer", () => {
    const host = { detected: true, version: "2.2.5", active: true }
    expect(planHost(host, "opencode", true, true)).toBe("disabled")
    expect(planHost(host, "opencode", false, true)).toBe("config_conflict")
    expect(planHost(host, "opencode", false, false)).toBe("ready_to_configure")
    expect(planHost({ ...host, active: false }, "opencode", false, false)).toBe("configured_pending_activation")
  })
  it("rejects older release tuples and a prerelease replacing its stable release", () => {
    expect(isDowngrade("0.10.0", "0.9.0")).toBe(true)
    expect(isDowngrade("1.0.0", "1.0.0-rc.1")).toBe(true)
    expect(isDowngrade("1.0.0-rc.1", "1.0.0")).toBe(false)
    expect(isDowngrade("0.8.0", "0.9.0")).toBe(false)
  })
})
