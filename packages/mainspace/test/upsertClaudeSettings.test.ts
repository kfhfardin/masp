import { describe, expect, it } from "vitest"
import { parse } from "jsonc-parser"
import { HOOK_EVENTS, maspHookEvents, upsertClaudeSettings } from "../src/setup/claude.js"

const opts = { hookPath: "C:\\Users\\ana\\.masp\\claude-code\\hook.js", nodePath: "C:\\Program Files\\nodejs\\node.exe" }
const asyncOurs = { type: "command", command: opts.nodePath, args: [opts.hookPath], async: true, timeout: 20 }
const syncOurs = { type: "command", command: opts.nodePath, args: [opts.hookPath], timeout: 20 }
// SessionStart and UserPromptSubmit inject context and Stop may block with a dispatch, so they run synchronously;
// the others never delay Claude.
const oursFor = (ev: string) => (["SessionStart", "UserPromptSubmit", "Stop", "PreToolUse"].includes(ev) ? syncOurs : asyncOurs)
const ours = asyncOurs
const read = (text: string) => parse(text, [], { allowTrailingComma: true }) as { hooks: Record<string, { matcher?: string; hooks: unknown[] }[]>; [k: string]: unknown }

describe("upsertClaudeSettings", () => {
  it("creates a minimal document with one handler per event when the file is missing or empty", () => {
    for (const input of [undefined, "", " \n"]) {
      const doc = read(upsertClaudeSettings(input, opts))
      expect(Object.keys(doc.hooks).sort()).toEqual([...HOOK_EVENTS].sort())
      for (const ev of HOOK_EVENTS) expect(doc.hooks[ev]).toEqual([{ hooks: [oursFor(ev)] }])
    }
  })

  it("adds to an existing settings file, keeping other hooks, other keys and formatting", () => {
    const input = `{
  "permissions": { "allow": ["Bash(git *)"] },
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "./block-rm.sh" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }]
  }
}
`
    const out = upsertClaudeSettings(input, opts)
    const doc = read(out)
    expect(doc.permissions).toEqual({ allow: ["Bash(git *)"] })
    expect(doc.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: "./block-rm.sh" }] }, { hooks: [syncOurs] }])
    expect(doc.hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "say done" }] }, { hooks: [syncOurs] }])   // appended after the foreign one
    for (const ev of HOOK_EVENTS.filter((e) => e !== "Stop" && e !== "PreToolUse")) expect(doc.hooks[ev]).toEqual([{ hooks: [oursFor(ev)] }])
    expect(out).toContain('"permissions": { "allow": ["Bash(git *)"] }')                                          // untouched bytes
    expect(maspHookEvents(out).sort()).toEqual([...HOOK_EVENTS].sort())
  })

  it("replaces an existing MASP handler in place (old node path, shell form, any slash style) and is idempotent", () => {
    const input = `{ "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "node /home/ana/.masp/claude-code/hook.js" }, { "type": "command", "command": "other" }] }] } }`
    const once = upsertClaudeSettings(input, opts)
    expect(read(once).hooks.SessionStart).toEqual([{ hooks: [syncOurs, { type: "command", command: "other" }] }])
    expect(upsertClaudeSettings(once, opts)).toBe(once)
    const moved = upsertClaudeSettings(once, { ...opts, nodePath: "/usr/local/bin/node" })
    expect((read(moved).hooks.SessionStart[0]!.hooks[0] as { command: string }).command).toBe("/usr/local/bin/node")
    expect(read(moved).hooks.SessionStart[0]!.hooks).toHaveLength(2)
  })

  it("refuses to touch a file it cannot parse", () => {
    expect(() => upsertClaudeSettings("{ not json", opts)).toThrow(/could not be parsed/)
  })
})
