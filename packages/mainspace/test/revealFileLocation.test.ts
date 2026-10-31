import { expect, it } from "vitest"
import { revealFileLocation } from "../src/services/shared-files.js"

it("reveals the exact path as an argument, and rejects network, relative and missing paths", async () => {
  const calls: { command: string; args: string[] }[] = []
  const deps = { platform: "win32" as const, stat: async () => ({ isDirectory: () => false }), launch: async (command: string, args: string[]) => { calls.push({ command, args }) } }
  const path = String.raw`C:\Users\test\my report & notes.md`
  await revealFileLocation(path, deps)
  expect(calls).toEqual([{ command: "explorer.exe", args: ["/select," + path] }])
  for (const bad of ["relative.txt", String.raw`\\server\share\file.txt`, String.raw`\\.\device`, "C:\\bad\nname"]) {
    await expect(revealFileLocation(bad, deps)).rejects.toMatchObject({ code: "INVALID_FILE_PATH" })
  }
  await expect(revealFileLocation(path, { ...deps, stat: async () => { throw new Error("not found") } })).rejects.toMatchObject({ code: "FILE_NOT_AVAILABLE" })
  expect(calls).toHaveLength(1)
})
