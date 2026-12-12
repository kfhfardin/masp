import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, registerBody, registrationHeaders, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { addHostConnector, hostFilesEnv } from "../helpers/host-connector.js"

// LLD 15 §6.5 and §6.11, and the owner's one hard rule that a cache is never broken: a session that was given the three
// tools learns of a share once, at its next prompt, at the tail of what its model reads, with no turn started for it and
// every earlier byte of its request where it was. A rebuilt context names the connector in its context line instead. A
// session registered by an older adapter (no tool contract) is told nothing.
const available = harnesses.filter((h) => h.available())
for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} shares, ${user.platform} is told]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig
    const name = `i86_${sharer.platform.replace("-", "_")}`

    beforeAll(async () => {
      own = await sharer.open()
      other = await user.open()
      addHostConnector(sharer.platform, own.home, { name, tools: ["ping"] })
      server = await startServer({ env: hostFilesEnv(own.home) })
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
      addHostConnector(sharer.platform, own.home, { name, tools: ["ping"] })
    }, 240_000)

    afterAll(async () => {
      await server?.stop()
      await own?.close()
      await other?.close()
    })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string; handle: string } | undefined
    const dispatches = async (agent: string) => (await get(server.baseUrl, `/v1/dispatches?agent_id=${agent}&limit=50`)).json.dispatches as Dispatch[]

    // The model request as the host sends it (OpenCode), or what the host's hook gave the model for this prompt.
    type Request = { messages: { role: string; content: unknown }[] }
    const j = (v: unknown) => JSON.stringify(v)
    const asRequest = (out: string | undefined): Request | undefined => { try { const r = JSON.parse(out ?? "") as Request; return Array.isArray(r.messages) ? r : undefined } catch { return undefined } }
    const isPrefix = (x: Request, y: Request) => j(y.messages.slice(0, x.messages.length)) === j(x.messages)

    it("I86: the share is told once, at the tail of the next prompt, with no turn started and no earlier byte changed", async () => {
      const reader = await other.openSession("Reader", other.projectA)
      await waitFor(async () => Boolean(await agentOf(reader)), 15_000, "the reader registered")
      const readerID = (await agentOf(reader))!.agent_id
      const seen = async (out: string | undefined) => out ?? (await other.modelContext(reader, readerID)) ?? ""

      // The first context: the rules sentence (this session has the three tools), and no line yet (nothing is shared).
      const first = await seen(await other.prompt(reader, "first turn"))
      expect(first).toContain("Use your own host's connector when you have one.")
      expect(first).not.toContain("Common tools (")
      const r1 = asRequest(first)

      // An Agent registered by an older adapter: no tool contract, so it must be told nothing.
      const old = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: registrationHeaders(server.baseUrl, user.platform), body: JSON.stringify({ ...registerBody({ platform: user.platform, host_session_id: `i86-old-${name}`, handle: `@i86-old-${user.platform}` }), host_created_at: Date.now(), host_updated_at: Date.now() }) })
      const oldID = ((await old.json()) as { agent_id: string }).agent_id

      const sharing = await own.openSession("Sharer", own.projectA)
      await waitFor(async () => Boolean(await agentOf(sharing)), 15_000, "the sharer registered")
      expect(await own.callTool(sharing, "masp_tool_share", { name })).toMatchObject({ result: "shared" })
      const line = `[MASP] Common tool added: ${name} (shared by ${(await agentOf(sharing))!.handle} for all agents). Find its tools with masp_tool_find.`

      // Queued for the reader, never waking it; nothing for the older session.
      await waitFor(async () => (await dispatches(readerID)).some((d) => d.text === line), 10_000, "the notice queued")
      const notice = (await dispatches(readerID)).find((d) => d.text === line)!
      expect(notice).toMatchObject({ kind: "system", wake: false })
      expect((await dispatches(oldID)).filter((d) => d.text.includes("Common tool"))).toEqual([])

      // At the next prompt it reaches the model, at the tail, once; earlier bytes are unchanged.
      const count = (text: string) => text.split(line).length - 1
      // OpenCode steers it into the running turn, so that turn is held open until it is there (as in I54).
      const hold = (other as unknown as { holdTurn?: (s: HostSession) => Promise<() => void> }).holdTurn
      const release = hold ? await hold.call(other, reader) : undefined
      const second = release ? undefined : await other.prompt(reader, "second turn")
      try {
        if (release) await waitFor(async () => (await dispatches(readerID)).find((d) => d.text === line)?.state !== "pending", 30_000, "the notice claimed into the running turn")
      } finally { release?.() }
      if (r1) {
        // OpenCode: the whole request is observable. The notice is in the session once, and every earlier byte stays.
        await waitFor(async () => j(await other.modelInputs(reader)).includes(line), 30_000, "the notice in the session")
        const latest = asRequest(await other.modelContext(reader, readerID))!
        expect(isPrefix(r1, latest)).toBe(true)
        expect(count(j(latest.messages.slice(r1.messages.length)))).toBe(1)
      } else {
        // Claude Code and Codex: what the prompt hook gave the model with this prompt, and nothing again with the next.
        expect(count(second ?? "")).toBe(1)
        expect(count(await other.prompt(reader, "third turn") ?? "")).toBe(0)
      }
      await waitFor(async () => (await dispatches(readerID)).find((d) => d.text === line)?.state !== "pending", 20_000, "the notice delivered")

      // A rebuilt context names the connector in its line instead.
      const compacted = await other.compact(reader)
      // OpenCode shows the rebuilt context on the next model request after the compaction.
      const rebuilt = r1 ? await seen(await other.prompt(reader, "after compaction")) : await seen(compacted)
      expect(rebuilt).toContain(`Common tools (masp_tool_find to browse, masp_tool_call to use): ${name}`)
    }, 180_000)
  })
}
