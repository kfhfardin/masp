import { describe, expect, it } from "vitest"
import { classifyFailure, retryDelay } from "../src/relay/policy.js"

describe("classifyFailure", () => {
  it("separates session loss and transient failure from terminal credential/configuration failures", () => {
    expect(classifyFailure(404)).toBe("session_lost")
    for (const status of [undefined, 408, 429, 503]) expect(classifyFailure(status)).toBe("retry_wait")
    for (const status of [401, 403]) expect(classifyFailure(status)).toBe("auth_required")
    expect(classifyFailure(400)).toBe("incompatible")
  })
  it("bounds jittered retries for an indefinitely unavailable backend", () => {
    expect(retryDelay(0, 1)).toBe(1000)
    expect(retryDelay(1000, 1)).toBe(30_000)
    expect(retryDelay(1000, 0)).toBe(24_000)
  })
})
