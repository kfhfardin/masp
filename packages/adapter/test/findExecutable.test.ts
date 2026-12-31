import { expect, it } from "vitest"
import { findExecutable } from "../src/install/process.js"

const on = (files: string[]) => (path: string) => files.includes(path)

it("on Windows takes only a file Windows can run, so an extensionless file earlier on PATH is passed over", () => {
  const env = { PATH: "C:\\shims;C:\\Program Files\\nodejs" }
  expect(findExecutable("npm", undefined, env, "win32", on(["C:\\shims\\npm", "C:\\Program Files\\nodejs\\npm.cmd"]))).toBe("C:\\Program Files\\nodejs\\npm.cmd")
  expect(findExecutable("npm", undefined, env, "win32", on(["C:\\shims\\npm", "C:\\shims\\npm.cmd", "C:\\Program Files\\nodejs\\npm.cmd"]))).toBe("C:\\shims\\npm.cmd")
  expect(findExecutable("claude", undefined, env, "win32", on(["C:\\shims\\claude.cmd", "C:\\shims\\claude.exe"]))).toBe("C:\\shims\\claude.exe")
  expect(findExecutable("run", undefined, { Path: "C:\\tools" }, "win32", on(["C:\\tools\\run.bat"]))).toBe("C:\\tools\\run.bat")
  expect(findExecutable("npm", undefined, env, "win32", on(["C:\\shims\\npm"]))).toBeUndefined()
})

it("elsewhere takes the bare name, and an explicit path that exists comes first", () => {
  expect(findExecutable("npm", undefined, { PATH: "/a:/b" }, "linux", on(["/b/npm"]))).toBe("/b/npm")
  expect(findExecutable("npm", undefined, { PATH: "/a:/b" }, "darwin", on(["/a/npm.cmd"]))).toBeUndefined()
  expect(findExecutable("codex", "C:\\x\\codex", { PATH: "C:\\y" }, "win32", on(["C:\\x\\codex", "C:\\y\\codex.exe"]))).toBe("C:\\x\\codex")
  expect(findExecutable("codex", "C:\\missing", { PATH: "C:\\y" }, "win32", on(["C:\\y\\codex.exe"]))).toBe("C:\\y\\codex.exe")
})
