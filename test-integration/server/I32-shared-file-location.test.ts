import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { expect, it } from "vitest"
import type { Message, SubspaceView } from "@masp/shared"
import { startServer, waitFor, authHeaders } from "../helpers/server.js"
import { agents, consented as ok, joinMembers } from "../helpers/subspaces.js"

it("I32: only same-origin shared file locations can be revealed; metadata never exposes secret values", async () => {
  const server = await startServer()
  try {
    const base = server.baseUrl
    const [a, b] = await agents(base, ["file-owner", "file-member"])
    const { subspace_id: id } = await ok<{ subspace_id: string }>(base, "/v1/subspaces", { agent_id: a, purpose: "File sharing", members: [b] })
    await joinMembers(base, id, [b!])
    const path = join(server.dataDir, "regression testing & notes.md")
    writeFileSync(path, "synthetic file content\n")
    const root = "/v1/subspaces/" + id
    const message = await ok<Message>(base, root + "/messages", { agent_id: a, text: "Regression Testing: " + path })
    await ok(base, root + "/secrets", { agent_id: a, for: b, name: "synthetic_token", value: "never-visible-in-the-shared-panel" })
    const view = await ok<SubspaceView>(base, root + "?limit=1")
    expect(view.shared_files).toEqual([expect.objectContaining({ label: "Regression Testing", path, message_id: message.message_id })])
    expect(JSON.stringify(view)).not.toContain("never-visible-in-the-shared-panel")
    const reveal = async (payload: unknown, origin?: string) => fetch(base + root + "/files/reveal", {
      method: "POST", headers: { "content-type": "application/json", authorization: authHeaders(base).authorization!, ...(origin ? { origin } : {}) }, body: JSON.stringify(payload),
    })
    expect((await reveal({ message_id: message.message_id, path })).status).toBe(403)
    expect((await reveal({ message_id: message.message_id, path }, "https://unrelated.invalid")).status).toBe(403)
    expect((await reveal({ message_id: message.message_id, path: join(server.dataDir, "not-shared.md") }, base)).status).toBe(404)
    const missing = join(server.dataDir, "missing.md")
    const absent = await ok<Message>(base, root + "/messages", { agent_id: a, text: "Missing: " + missing })
    const failed = await reveal({ message_id: absent.message_id, path: missing }, base)
    expect(failed.status).toBe(404)
    expect(await failed.json()).toMatchObject({ error: "FILE_NOT_AVAILABLE" })

    // Windows exercises the installed file manager against this disposable file. Unix CI uses a
    // PATH-local executable to record the OS handoff without requiring a graphical session.
    if (process.platform === "win32") {
      const opened = await reveal({ message_id: message.message_id, path }, base)
      expect(opened.status).toBe(200)
      expect(await opened.json()).toEqual({ opened: true })
    } else {
      const bin = join(server.dataDir, "bin"), log = join(server.dataDir, "reveal.log")
      mkdirSync(bin)
      const command = join(bin, process.platform === "darwin" ? "open" : "xdg-open")
      writeFileSync(command, '#!/bin/sh\nprintf "%s\\n" "$@" > "$I32_REVEAL_LOG"\n')
      chmodSync(command, 0o755)
      const child = await startServer({ env: { PATH: bin + delimiter + process.env.PATH, I32_REVEAL_LOG: log } })
      try {
        const [owner] = await agents(child.baseUrl, ["os-owner"])
        const room = await ok<{ subspace_id: string }>(child.baseUrl, "/v1/subspaces", { agent_id: owner, purpose: "OS handoff", members: [] })
        const msg = await ok<Message>(child.baseUrl, `/v1/subspaces/${room.subspace_id}/messages`, { agent_id: owner, text: "File: " + path })
        const r = await fetch(`${child.baseUrl}/v1/subspaces/${room.subspace_id}/files/reveal`, { method: "POST", headers: authHeaders(child.baseUrl), body: JSON.stringify({ message_id: msg.message_id, path }) })
        expect(r.status).toBe(200)
        await waitFor(async () => { try { return readFileSync(log, "utf8").includes(process.platform === "darwin" ? path : dirname(path)) } catch { return false } }, 3000, "file-manager invocation")
      } finally { await child.stop() }
    }
  } finally { await server.stop() }
})
