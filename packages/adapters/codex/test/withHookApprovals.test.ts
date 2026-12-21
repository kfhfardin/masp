import { expect, it } from "vitest"
import { withHookApprovals } from "../src/binding.js"

// LLD 16 §19.7 (D7): the user's approval of MASP's hooks, recorded in Codex's config.toml the way Codex records it. Pure.
const KEY = String.raw`C:\Users\me\.codex\hooks.json:post_tool_use:0:0`
const HASH = "sha256:" + "ab".repeat(32)

it("adds one table for each approved hook and leaves the rest of the file as it was", () => {
  const before = 'model = "gpt"\n\n[mcp_servers.masp]\ncommand = "node"\n'
  const after = withHookApprovals(before, [{ key: KEY, hash: HASH }])
  expect(after.startsWith(before.trimEnd())).toBe(true)
  expect(after).toContain(`[hooks.state.'${KEY}']\ntrusted_hash = "${HASH}"\n`)
  expect(after.endsWith("\n")).toBe(true)
  // Recording the same approval again changes nothing.
  expect(withHookApprovals(after, [{ key: KEY, hash: HASH }])).toBe(after)
})

it("replaces the table of a hook whose command changed, and only that one", () => {
  const other = String.raw`C:\Users\me\.codex\hooks.json:stop:0:0`
  const before = `model = "gpt"\n\n[hooks.state.'${KEY}']\ntrusted_hash = "sha256:${"00".repeat(32)}"\n\n[hooks.state.'${other}']\ntrusted_hash = "sha256:${"11".repeat(32)}"\n`
  const after = withHookApprovals(before, [{ key: KEY, hash: HASH }])
  expect(after.split(`[hooks.state.'${KEY}']`)).toHaveLength(2)
  expect(after).toContain(`trusted_hash = "${HASH}"`)
  expect(after).not.toContain("00".repeat(32))
  expect(after).toContain(`[hooks.state.'${other}']\ntrusted_hash = "sha256:${"11".repeat(32)}"`)
})

it("writes nothing for a key that cannot stand in a literal string or a hash that is not one", () => {
  const before = 'model = "gpt"\n'
  expect(withHookApprovals(before, [{ key: "it's:stop:0:0", hash: HASH }])).toBe(before)
  expect(withHookApprovals(before, [{ key: KEY, hash: "not-a-hash" }])).toBe(before)
  expect(withHookApprovals(before, [{ key: KEY + "\n[projects.'x']", hash: HASH }])).toBe(before)
})
