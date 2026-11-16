import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { FileStore } from "../src/file-store.js"

describe("FileStore.setAgent", () => {
  it("keeps each session's record apart, so hooks writing at the same moment never lose another session's marks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "masp-filestore-"))
    try {
      // Two hook processes, each with its own store over the same directory.
      const first = new FileStore(dir), second = new FileStore(dir)
      await first.setAgent("ses-a", { agentID: "agt_a", registeredAt: 1 })
      await second.setAgent("ses-b", { agentID: "agt_b", registeredAt: 2 })
      const a = (await first.getAgent("ses-a"))!, b = (await second.getAgent("ses-b"))!
      // Both read, then both write their mark: with one shared file the second write would have dropped the first.
      await first.setAgent("ses-a", { ...a, meta: { contextMark: { given: true } } })
      await second.setAgent("ses-b", { ...b, meta: { contextMark: { given: true } } })
      const reread = new FileStore(dir)
      expect(await reread.getAgent("ses-a")).toEqual({ agentID: "agt_a", registeredAt: 1, meta: { contextMark: { given: true } } })
      expect(await reread.getAgent("ses-b")).toEqual({ agentID: "agt_b", registeredAt: 2, meta: { contextMark: { given: true } } })
      expect(await reread.getAgent("cx:store:thread/with:odd chars")).toBeUndefined()
      await reread.setAgent("cx:store:thread/with:odd chars", { agentID: "agt_c", registeredAt: 3 })
      expect((await new FileStore(dir).getAgent("cx:store:thread/with:odd chars"))?.agentID).toBe("agt_c")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("reads records written before the per-session layout, and a newer record wins", async () => {
    const dir = mkdtempSync(join(tmpdir(), "masp-filestore-"))
    try {
      writeFileSync(join(dir, "agents.json"), JSON.stringify({ old: { agentID: "agt_old", registeredAt: 5, meta: { contextMark: { given: true } } } }))
      const store = new FileStore(dir)
      expect(await store.getAgent("old")).toEqual({ agentID: "agt_old", registeredAt: 5, meta: { contextMark: { given: true } } })
      await store.setAgent("old", { agentID: "agt_old", registeredAt: 5, meta: { contextMark: { given: false } } })
      expect((await store.getAgent("old"))?.meta).toEqual({ contextMark: { given: false } })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
