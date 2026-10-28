import { describe, expect, it } from "vitest"
import { SessionFilter } from "../src/filter.js"

describe("SessionFilter.acceptsLive", () => {
  const filter = new SessionFilter("C:\\Users\\ana\\src\\app")

  it("accepts any session in this location: parent or child, any age", () => {
    expect(filter.acceptsLive({ location: { directory: "C:\\Users\\ana\\src\\app" } })).toBe(true)
    expect(filter.acceptsLive({ location: { directory: "c:/users/ana/src/app/" } })).toBe(true)
  })

  it("rejects sessions from another location", () => {
    expect(filter.acceptsLive({ location: { directory: "C:\\Users\\ana\\src\\other" } })).toBe(false)
    expect(filter.acceptsLive({ location: { directory: "C:\\Users\\ana\\src\\app\\sub" } })).toBe(false)
  })
})
