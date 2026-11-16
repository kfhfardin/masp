import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { join } from "node:path"
import { legacySetupHarnesses as harnesses, type Rig } from "../harness/index.js"
import { agentSideGet, freePort, get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let rig: Rig
    let port: number
    let server: RunningServer | undefined

    beforeAll(async () => {
      if (skip) return
      rig = await h.open()
      port = await freePort()
      rig.seedForeignConfig()
      server = await startServer({ port, dataDir: join(rig.home, ".masp") })
    }, 60_000)

    afterAll(async () => {
      if (skip) return
      await server?.stop()
      await rig.close()
    })

    it.skipIf(skip)("I16a: setup installs the adapter and configures the platform without touching anything else", () => {
      const r = rig.masp("setup", "--platform", h.platform, "--port", String(port), "--no-service", "--no-restart", "--no-open")
      expect(r.code).toBe(0)
      expect(rig.adapterFilesPresent()).toBe(true)
      const text = rig.configText()
      expect(text).toContain("keep me")                                   // the foreign entry survived
      expect(rig.ourEntries()).toBe(1)
      expect(rig.toolsConfigured(`http://127.0.0.1:${port}`)).toBe(true)  // Box 2 D7: the discovery tools are reachable
      const again = rig.masp("setup", "--platform", h.platform, "--port", String(port), "--no-service", "--no-restart", "--no-open")
      expect(again.code).toBe(0)
      expect(rig.configText()).toBe(text)                                 // idempotent
    })

    it.skipIf(skip)("I16b: doctor fails while MainSpace is down and passes once everything is up", async () => {
      await server!.stop()
      server = undefined
      expect(rig.masp("doctor", "--platform", h.platform, "--server", `http://127.0.0.1:${port}`).code).not.toBe(0)
      server = await startServer({ port, dataDir: join(rig.home, ".masp") })
      expect(rig.masp("setup", "--platform", h.platform, "--port", String(port), "--no-service", "--no-restart", "--no-open", "--wait").code).toBe(0)
      const r = rig.masp("doctor", "--platform", h.platform, "--server", `http://127.0.0.1:${port}`)
      expect(r.code).toBe(0)
      expect(JSON.parse(r.out)).toHaveProperty("ok", true)
      // LLD 11: doctor says whether this host's Agents report token usage (report only; it never changes ok).
      expect(["idle", "reporting", "silent"]).toContain(JSON.parse(r.out).usage?.[h.platform]?.status)
    })

    it.skipIf(skip)("I16c: the platform loads the adapter from what setup wrote and registers a new session live", async () => {
      expect(await rig.adapterActive()).toBe(true)
      const s = await rig.openSession("after masp setup")
      await waitFor(
        async () => (await get(server!.baseUrl, "/v1/agents")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id),
        5_000,
        "registration",
      )
      const row = (await agentSideGet(server!.baseUrl, "/v1/agents", h.platform)).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id)
      expect(row).toMatchObject({ platform: h.platform, origin: "live", presence: "online", title: "after masp setup" })
    }, 120_000)
  })
}
