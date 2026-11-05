import { expect, it } from "vitest"
import { join } from "node:path"
import { windowsPowerShell } from "../src/install/process.js"

const expected = (root: string) => join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

it("names Windows PowerShell under the system root only, never through PATH or the current directory", () => {
  const present = () => true, absent = () => false
  expect(windowsPowerShell({ SystemRoot: "C:\\Windows" }, present)).toBe(expected("C:\\Windows"))
  expect(windowsPowerShell({ SystemRoot: "D:\\Win" }, present)).toBe(expected("D:\\Win"))
  expect(windowsPowerShell({ windir: "C:\\Windows" }, present)).toBe(expected("C:\\Windows"))
  expect(windowsPowerShell({ SystemRoot: "C:\\Windows", PATH: "C:\\planted" }, absent)).toBeUndefined()
  expect(windowsPowerShell({ PATH: "C:\\planted" }, present)).toBeUndefined()
  expect(windowsPowerShell({}, present)).toBeUndefined()
  let asked: string | undefined
  windowsPowerShell({ SystemRoot: "C:\\Windows" }, path => { asked = path; return true })
  expect(asked).toBe(expected("C:\\Windows"))
})
