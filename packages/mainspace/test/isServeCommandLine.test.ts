import { expect, it } from "vitest"
import { isServeCommandLine } from "../src/setup/safe.js"

it("recognizes a MainSpace server command line (checkout or installed package) and nothing else", () => {
  expect(isServeCommandLine('"C:\\Program Files\\nodejs\\node.exe" "C:\\src\\masp\\packages\\mainspace\\dist\\cli.js" serve')).toBe(true)
  expect(isServeCommandLine("node C:\\Users\\u\\.masp\\runtime\\0.11.0\\node_modules\\@kfhfardin\\masp\\dist\\cli.js serve")).toBe(true)
  expect(isServeCommandLine("/usr/bin/node /opt/masp/dist/cli.js serve --x")).toBe(true)
  for (const other of ["notepad.exe", "node C:\\app\\server.js serve", "node C:\\src\\masp\\dist\\cli.js doctor", "node C:\\other\\dist\\cli.js serve", "chrome.exe --serve masp", ""]) expect(isServeCommandLine(other), other).toBe(false)
})
