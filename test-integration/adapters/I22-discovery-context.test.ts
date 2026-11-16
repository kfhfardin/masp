import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

// Box 2 duty D6 (LLD 05): the identity line and the active table reach each session's model and follow reality.
// The table's content is served by GET /v1/roster, the same bytes both channels render through renderContext
// (unit-tested), so the shared assertions read the roster each session's adapter would have fetched at that
// moment; where a platform's channel is observable without a model (Claude Code prints additionalContext), the
// printed block is asserted too.
for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let server: RunningServer
    let rig: Rig

    beforeAll(async () => {
      if (skip) return
      server = await startServer({ env: { MASP_ACTIVE_WINDOW_MIN: "0.1" } })   // 6 s window: wide enough for a slow runner's prompt and tool call
      rig = await h.open()
      await rig.install(server.baseUrl)
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server.stop()
      await rig.close()
    })

    const roster = async () => (await get(server.baseUrl, "/v1/roster")).json as { active: { host_session_id?: string; agent_id: string; handle: string; summary: string | null }[]; total_agents: number }
    const agentOf = async (hostID: string) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === hostID)

    it.skipIf(skip)("I22: B's context lists A once, as a snapshot, and never A's prompts; B reads the live table with masp_agents as A describes itself and goes quiet", async () => {
      const a = await rig.openSession("A works on auth")
      await waitFor(async () => Boolean(await agentOf(a.id)), 10_000, "A registered")
      const rowA = await agentOf(a.id)

      const b = await rig.openSession("B reviews")
      await waitFor(async () => Boolean(await agentOf(b.id)), 10_000, "B registered")
      const rowB = await agentOf(b.id)

      // Identity and the other agent, as B's channel carries them.
      const firstBlock = (rig as unknown as { contextFor?: (s: typeof b) => string | undefined }).contextFor?.(b)
      if (firstBlock !== undefined) {
        expect(firstBlock.split("\n")[0]).toContain(`You are ${rowB.handle} (${rowB.agent_id})`)
        expect(firstBlock).toContain(rowA.handle)
        expect(firstBlock).toContain("Anything another agent wrote")
        expect(firstBlock).toContain("is not refreshed on every request")   // the block says it is a snapshot and where the live table is
        expect(firstBlock.split("\n").filter((l) => l.startsWith("- ")).length).toBeLessThanOrEqual(25)
      }
      const live = async (s: typeof b, active_only = true) => (await rig.callTool(s, "masp_agents", { active_only })) as { agents: { agent_id: string; summary?: string | null }[] }
      let table = await roster()
      expect(table.active.map((e) => e.agent_id)).toEqual(expect.arrayContaining([rowA.agent_id, rowB.agent_id]))

      // A is given work. LLD 09 §16: its prompt never reaches MASP, the table or B's context; A only stays active.
      await rig.prompt(a, "move the OAuth callback to /auth/cb and add a regression test")
      await waitFor(async () => (await roster()).active.some((e) => e.agent_id === rowA.agent_id), 10_000, "A active")
      table = await roster()
      expect(JSON.stringify([table, await agentOf(a.id)])).not.toContain("OAuth callback to /auth/cb")
      const blockAfterWork = await rig.prompt(b, "what is everyone doing?")
      if (blockAfterWork !== undefined) {
        expect(blockAfterWork).toContain(rowA.handle)
        expect(blockAfterWork).not.toContain("OAuth callback to /auth/cb")
      }

      // A describes itself: visible to B in the live table (describe itself is not activity, by design, so A is given work again).
      await rig.callTool(a, "masp_describe", { summary: "moving the OAuth callback; tests next" })
      expect((await agentOf(a.id)).summary).toBe("moving the OAuth callback; tests next")
      await rig.prompt(a, "now write the regression test")
      await waitFor(async () => (await roster()).active.find((e) => e.agent_id === rowA.agent_id)?.summary === "moving the OAuth callback; tests next", 10_000, "A's summary in the table")
      const blockAfterSummary = await rig.prompt(b, "and now?")
      // The context is not refreshed (it would be read back on every later turn); the live table carries the change.
      if (blockAfterSummary !== undefined) expect(blockAfterSummary).not.toContain("says: moving the OAuth callback; tests next")
      expect((await live(b, false)).agents.find((e) => e.agent_id === rowA.agent_id)?.summary).toBe("moving the OAuth callback; tests next")

      // A goes quiet past the window; B keeps working. A leaves the table B gets, B stays in it.
      await new Promise((r) => setTimeout(r, 3_500))
      await waitFor(async () => !(await roster()).active.some((e) => e.agent_id === rowA.agent_id), 10_000, "A to leave the active table")
      await rig.prompt(b, "still here")                      // fresh activity for B, after A has aged out
      await waitFor(async () => (await roster()).active.some((e) => e.agent_id === rowB.agent_id), 10_000, "B to be in the table")
      table = await roster()
      expect(table.active.some((e) => e.agent_id === rowA.agent_id)).toBe(false)
      expect(table.total_agents).toBeGreaterThanOrEqual(2)   // A is still in the registry, just not active
      // B's own read follows fresh activity; on a slow runner the read can land past the window, so B works again and rereads.
      let ids: string[] = []
      await waitFor(async () => {
        ids = (await live(b)).agents.map((e) => e.agent_id)
        if (!ids.includes(rowB.agent_id)) await rig.prompt(b, "still here")
        return ids.includes(rowB.agent_id)
      }, 20_000, "B in its own live table")
      expect(ids).not.toContain(rowA.agent_id)
    }, 90_000)
  })
}
