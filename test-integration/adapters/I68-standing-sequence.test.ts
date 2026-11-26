import { expect, it } from "vitest"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import type { HostSession } from "../harness/harness.js"
import { installedCli, runNode } from "../helpers/universal.js"
import { startServer, waitFor } from "../helpers/server.js"

// LLD 14 §9 (Part A): after setup, a room's whole life runs with no host prompt and no MASP form: open, invite, join, say,
// set a field, read, describe, hand over and take a secret, and leave (LLD 14 §4.9: secrets ask nothing either). With
// `permissions: ask` MASP leaves the host's own permission layer as it was. Unlike I34, no session is given "allow every tool"
// first: the host layer is the installer's.
const FREE = ["masp_subspace_open", "masp_subspace_invite", "masp_subspace_accept", "masp_subspace_say", "masp_field_set", "masp_subspace_read", "masp_describe", "masp_secret_put", "masp_secret_take", "masp_subspace_leave"]
type Json = Record<string, unknown>

for (const h of harnesses) it.skipIf(!h.available())(`I68 [${h.platform}]: a room's whole life, secrets included, asks nothing after setup; permissions: ask leaves the host layer untouched`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") }), base = server.baseUrl
  try {
    await rig.install(base)
    const a = await rig.openSession("I68 owner"), b = await rig.openSession("I68 joiner")
    const rows = async () => (await (await fetch(base + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 2, 20000, "I68 registrations")
    const bID = (await rows()).find(r => r.host_session_id === b.id)!.agent_id
    const native = rig as unknown as { host?: { toolApprovals: Json[]; env: NodeJS.ProcessEnv; codexHome: string }; native?(s: HostSession): string }
    const hook = (rig as unknown as { hook?(p: Json): string }).hook?.bind(rig)
    // The host's own permission layer for one MASP tool, in the host's default mode: Claude Code's PreToolUse decision.
    const claudeDecision = (s: HostSession, tool: string) => (JSON.parse(hook!({ session_id: s.id, cwd: s.directory, hook_event_name: "PreToolUse", tool_name: "mcp__masp__" + tool, tool_input: {}, permission_mode: "default" }).trim().split("\n").at(-1)!) as { hookSpecificOutput: { permissionDecision?: string } }).hookSpecificOutput.permissionDecision
    const asked = async () => {
      for (const s of [a, b]) expect(await rig.consentPrompts(s), s.id).toEqual([])
      if (native.host) expect(native.host.toolApprovals.map(p => p.threadId)).toEqual([])
    }

    if (h.platform === "claude-code") for (const tool of FREE) expect(claudeDecision(a, tool), tool).toBe("allow")
    if (h.platform === "codex") expect(readFileSync(join(native.host!.codexHome, "config.toml"), "utf8")).toMatch(/default_tools_approval_mode = "approve"/)

    const room = await rig.callTool(a, "masp_subspace_open", { purpose: "I68 standing permission" })
    const subspace_id = String(room.subspace_id)
    expect(room.error, JSON.stringify(room)).toBeUndefined()
    expect(await rig.callTool(a, "masp_subspace_invite", { subspace_id, agent: bID })).not.toHaveProperty("error")
    expect(await rig.callTool(b, "masp_subspace_accept", { subspace_id })).toMatchObject({ relation: "member" })
    expect(await rig.callTool(b, "masp_subspace_say", { subspace_id, text: "I68 joined" })).toHaveProperty("message_id")
    expect(await rig.callTool(a, "masp_subspace_say", { subspace_id, text: "I68 welcome" })).toHaveProperty("message_id")
    expect(await rig.callTool(b, "masp_field_set", { subspace_id, name: "status", type: "text", value: "reading" })).toMatchObject({ value: "reading" })
    const read = await rig.callTool(b, "masp_subspace_read", { subspace_id, since_seq: 0 }) as { messages?: { text: string }[] }
    expect(read.messages?.map(m => m.text)).toEqual(expect.arrayContaining(["I68 joined", "I68 welcome"]))
    expect(await rig.callTool(b, "masp_describe", { summary: "I68 joiner at work" })).not.toHaveProperty("error")
    await asked()

    // A secret is handed over and taken with no prompt and no MASP form, in either session.
    expect(await rig.callTool(a, "masp_secret_put", { subspace_id, name: "i68", value: "I68-synthetic-secret", for: bID })).toMatchObject({ name: "i68" })
    await asked()
    expect(await rig.callTool(b, "masp_secret_take", { subspace_id, name: "i68" })).toMatchObject({ value: "I68-synthetic-secret" })
    await asked()

    expect(await rig.callTool(b, "masp_subspace_leave", { subspace_id })).not.toHaveProperty("error")
    await asked()

    // `permissions: ask`: MASP makes no allowance in the host's own layer for any of these tools, the secret tools included.
    if (h.platform === "claude-code") {
      const metaPath = join(rig.home, ".masp", "claude-code", "meta.json")
      writeFileSync(metaPath, JSON.stringify({ ...JSON.parse(readFileSync(metaPath, "utf8")) as Json, permissions: "ask" }))
      for (const tool of FREE) expect(claudeDecision(a, tool), tool).toBeUndefined()
    } else if (h.platform === "codex") {
      const setup = await runNode(installedCli(rig.home), ["setup", "--platform", "codex", "--server", base, "--no-service", "--no-watch", "--permissions", "ask"], native.host!.env, rig.home)
      expect(setup.code, setup.err + setup.out).toBe(0)
      expect(readFileSync(join(native.host!.codexHome, "config.toml"), "utf8")).not.toMatch(/default_tools_approval_mode/)
    }
    // OpenCode has no host layer to touch: it does not ask before a plugin tool (spike S4), so nothing is written for it.
  } finally { await server.stop(); await rig.close() }
}, 180000)
