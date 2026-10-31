import { describe, expect, it } from "vitest"
import { isDowngrade, planHost } from "../src/install/policy.js"

describe("planHost", () => {
  it("does not equate config discovery or a future major version with compatibility", () => {
    expect(planHost({ detected: true, active: false }, "2.2.0", 2, false, false)).toBe("version_unknown")
    expect(planHost({ detected: true, version: "2.0.28", active: true }, "2.2.0", 2, false, false)).toBe("incompatible")
    expect(planHost({ detected: true, version: "3.0.0", active: true }, "2.2.0", 2, false, false)).toBe("incompatible")
  })
  it("respects an exclusion and user drift rather than repairing them on a timer", () => {
    const host = { detected: true, version: "2.2.5", active: true }
    expect(planHost(host, "2.2.0", 2, true, true)).toBe("disabled")
    expect(planHost(host, "2.2.0", 2, false, true)).toBe("config_conflict")
    expect(planHost(host, "2.2.0", 2, false, false)).toBe("ready_to_configure")
    expect(planHost({ ...host, active: false }, "2.2.0", 2, false, false)).toBe("configured_pending_activation")
  })
  it("rejects older release tuples and a prerelease replacing its stable release", () => {
    expect(isDowngrade("0.10.0", "0.9.0")).toBe(true)
    expect(isDowngrade("1.0.0", "1.0.0-rc.1")).toBe(true)
    expect(isDowngrade("1.0.0-rc.1", "1.0.0")).toBe(false)
    expect(isDowngrade("0.8.0", "0.9.0")).toBe(false)
  })
})
