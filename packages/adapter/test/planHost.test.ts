import { describe, expect, it } from "vitest"
import { isDowngrade, planHost } from "../src/install/policy.js"
import { newestCodexEngine } from "../src/hosts/codex.js"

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

// 2026-11-24: a Codex app update left its old 0.146 engine in %LOCALAPPDATA%\OpenAI\Codex\bin and put 0.171 in its Store package;
// MASP picked the old one by file date, recorded it, and doctor reported Codex incompatible.
it("records the newest accepted engine by version, not by file date; with none accepted, the newest readable one", () => {
  expect(newestCodexEngine([])).toBeUndefined()
  expect(newestCodexEngine([{ file: "bin/old", version: "0.146.0-alpha.9.2" }, { file: "app/new", version: "0.171.0-alpha.13" }])).toBe("app/new")
  expect(newestCodexEngine([{ file: "a", version: "0.171.0-alpha.13" }, { file: "b", version: "0.171.0" }, { file: "c", version: "0.171.0-alpha.2" }])).toBe("b")
  expect(newestCodexEngine([{ file: "a", version: "0.171.0-alpha.2" }, { file: "c", version: "0.171.0-alpha.13" }])).toBe("c")
  // A newer major is past Codex's ceiling: the accepted one is recorded; an unreadable one (a Store package that refuses to run) is skipped.
  expect(newestCodexEngine([{ file: "beyond", version: "1.0.0" }, { file: "ok", version: "0.166.0" }, { file: "denied" }])).toBe("ok")
  expect(newestCodexEngine([{ file: "old", version: "0.146.0" }, { file: "older", version: "0.120.0" }])).toBe("old")
  expect(newestCodexEngine([{ file: "denied" }])).toBe("denied")
})
