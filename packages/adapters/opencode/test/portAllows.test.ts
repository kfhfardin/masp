import { expect, it } from "vitest"
import { join } from "node:path"
import { portAllows } from "../src/port.js"

// LLD 16 §7.11: a Port session in OpenCode reads inside its thread's directory and calls MASP tools, nothing else. Pure.
const dir = join(process.cwd(), "proj")

it("allows the MASP tools and reads inside the thread's directory", () => {
  expect(portAllows("masp_subspace_say", [], dir)).toBe(true)
  expect(portAllows("read", ["src/a.ts"], dir)).toBe(true)
  expect(portAllows("grep", [join(dir, "src")], dir)).toBe(true)
  expect(portAllows("glob", ["**/*.ts"], dir)).toBe(true)
  expect(portAllows("list", [], dir)).toBe(true)
})

it("refuses reads outside it or of a .env file, the network, edits and commands, and tools that only start like a read", () => {
  expect(portAllows("read", ["../other/secret.txt"], dir)).toBe(false)
  expect(portAllows("read", [join(process.cwd(), ".masp", "owner.key")], dir)).toBe(false)
  expect(portAllows("read", [".env"], dir)).toBe(false)
  expect(portAllows("read", ["config/.env.local"], dir)).toBe(false)
  expect(portAllows("webfetch", ["https://example.com"], dir)).toBe(false)
  expect(portAllows("websearch", [], dir)).toBe(false)
  expect(portAllows("edit", ["src/a.ts"], dir)).toBe(false)
  expect(portAllows("bash", ["ls"], dir)).toBe(false)
  expect(portAllows("search_replace", ["src/a.ts"], dir)).toBe(false)
  expect(portAllows("readwrite_db", [], dir)).toBe(false)
})
