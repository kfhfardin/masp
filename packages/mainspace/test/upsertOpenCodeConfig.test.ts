import { describe, expect, it } from "vitest"
import { parse } from "jsonc-parser"
import { findMaspEntry, upsertOpenCodeConfig } from "../src/setup/config.js"

const opts = { pluginPath: "C:\\Users\\ana\\.masp\\opencode", server: "http://127.0.0.1:8787" }
const expected = { package: "C:/Users/ana/.masp/opencode", options: { server: "http://127.0.0.1:8787" } }
const read = (text: string) => parse(text, [], { allowTrailingComma: true }) as { plugins?: unknown[]; mcp?: unknown }

describe("upsertOpenCodeConfig", () => {
  it("creates a minimal document when the file is missing or empty", () => {
    for (const input of [undefined, "", "  \n"]) {
      const out = upsertOpenCodeConfig(input, opts)
      expect(read(out)).toEqual({ $schema: "https://opencode.ai/config.json", plugins: [expected] })
    }
  })

  it("adds the entry to an existing config, keeping comments, trailing commas and other settings byte for byte", () => {
    const input = `{
  "$schema": "https://opencode.ai/config.json",
  // my servers
  "mcp": {
    "servers": {
      "inferoptimal": { "type": "remote", "url": "https://www.inferoptimal.com/mcp", },
    },
  },
}
`
    const out = upsertOpenCodeConfig(input, opts)
    expect(out).toContain("// my servers")
    expect(out).toContain('"url": "https://www.inferoptimal.com/mcp", },')
    expect(read(out).mcp).toEqual(read(input).mcp)
    expect(read(out).plugins).toEqual([expected])
  })

  it("appends after other plugins and replaces an existing MASP entry in any of its forms, idempotently", () => {
    const input = `{ "plugins": ["some-other-plugin", "opencode-masp", { "package": "@kfhfardin/opencode-masp@0.1.0" }] }`
    const once = upsertOpenCodeConfig(input, opts)
    expect(read(once).plugins).toEqual(["some-other-plugin", expected, { package: "@kfhfardin/opencode-masp@0.1.0" }])
    const twice = upsertOpenCodeConfig(once, { ...opts, server: "https://masp.team.example" })
    expect(read(twice).plugins).toEqual(["some-other-plugin", { ...expected, options: { server: "https://masp.team.example" } }, { package: "@kfhfardin/opencode-masp@0.1.0" }])
    expect(upsertOpenCodeConfig(twice, { ...opts, server: "https://masp.team.example" })).toBe(twice)
    expect(findMaspEntry(twice)).toEqual({ package: "C:/Users/ana/.masp/opencode", server: "https://masp.team.example" })
  })

  it("replaces the 0.1–0.3 install path (~/.masp/plugin) in place on upgrade", () => {
    const input = `{ "plugins": [{ "package": "C:/Users/ana/.masp/plugin", "options": { "server": "http://127.0.0.1:8787" } }, "other"] }`
    expect(read(upsertOpenCodeConfig(input, opts)).plugins).toEqual([expected, "other"])
  })

  it("refuses to touch a file it cannot parse", () => {
    expect(() => upsertOpenCodeConfig("{ not json", opts)).toThrow(/could not be parsed/)
  })
})
