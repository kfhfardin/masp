import { expect, it } from "vitest"
import { safeBrowserUrl, unsafeWindowsArg } from "../src/setup/safe.js"

it("flags every character that can change what cmd.exe, a batch file or VBScript runs, and lets plain paths through", () => {
  for (const bad of ['a"b', "50%", "a&b", "a|b", "a<b", "a>b", "a^b", "a\nb", "a\rb"]) expect(unsafeWindowsArg(bad), bad).toBe(true)
  for (const ok of ["C:\\Users\\kfhfa\\.masp", "C:\\Program Files\\nodejs\\node.exe", "/home/u/.masp/masp.log", "8787"]) expect(unsafeWindowsArg(ok), ok).toBe(false)
  expect(safeBrowserUrl("http://127.0.0.1:8787/")).toBe(true)
  for (const bad of ["file:///C:/x", "javascript:alert(1)", "http://u:p@127.0.0.1:8787/", "http://127.0.0.1:8787/&calc", 'http://127.0.0.1/"x', "http://127.0.0.1/ x", "not a url"]) expect(safeBrowserUrl(bad), bad).toBe(false)
})
