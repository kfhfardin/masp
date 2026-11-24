import { expect, it } from "vitest"
import { newestCodexEngine } from "../src/hosts/codex.js"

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
