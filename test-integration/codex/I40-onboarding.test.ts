import { describe, it, expect } from "vitest"
import { NativeHost, codexBinary } from "./native.js"
import { startServer, waitFor } from "../helpers/server.js"
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { installedCli, runNode } from "../helpers/universal.js"

describe.skipIf(!codexBinary())("I40 Codex native onboarding", () => {
  it("routes a real child UserPromptSubmit to the child's context rather than the shared root", async () => {
    const host = new NativeHost(), server = await startServer()
    try {
      await host.open(); await host.install(server.baseUrl)
      const parent = (await host.call("thread/start", { cwd: host.project, approvalPolicy: "on-request" })).thread as { id: string }
      let sent = false
      host.responder = () => {
        if (sent) return []
        sent = true
        return [{ type: "function_call", id: "fc_child", call_id: "call_child", namespace: "multi_agent_v1", name: "spawn_agent", arguments: '{"message":"child context fixture"}' }]
      }
      await host.call("turn/start", { threadId: parent.id, input: [{ type: "text", text: "spawn child", text_elements: [] }] })
      let child: { id: string } | undefined
      await waitFor(async () => {
        child = ((await host.call("thread/list", { parentThreadId: parent.id, sourceKinds: ["subAgentThreadSpawn"], useStateDbOnly: true })).data as { id: string }[])[0]
        return Boolean(child)
      }, 15000, "child metadata")
      await waitFor(async () => ((await host.call("thread/read", { threadId: child!.id, includeTurns: false })).thread as { status: { type: string } }).status.type === "idle", 15000, "child ready")
      const before = host.modelInputs.length
      const self = await host.tool(child!.id, "masp_whoami", {})
      expect(self.platform).toBe("codex")
      expect(JSON.stringify(host.modelInputs.slice(before))).toContain(`[MASP] You are ${self.handle} (${self.agent_id}) on Codex`)
      expect(self.kind).toBe("subagent")
    } finally { await host.close(); await server.stop() }
  }, 90000)
  it("captures real thread metadata and loopback model execution", async () => {
    const host = new NativeHost()
    try {
      await host.open()
      appendFileSync(join(host.codexHome, "config.toml"), "\n[agents]\nmax_depth = 3\n")
      const capture = join(host.home, "hooks.jsonl")
      host.env.MASP_CAPTURE = capture
      const args = [process.execPath, join(process.cwd(), "test-integration/codex/capture.cjs"), "hook"]
      const command = args.map(arg => "'" + arg.replace(/'/g, "'\\''") + "'").join(" ")
      const commandWindows = "& " + args.map(arg => "'" + arg.replace(/'/g, "''") + "'").join(" ")
      writeFileSync(join(host.codexHome, "hooks.json"), JSON.stringify({ hooks: Object.fromEntries(["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop"].map(event => [event, [{ hooks: [{ type: "command", command, commandWindows }] }]])) }))
      await host.stop(); await host.start(); await host.trustFixtureHooks()
      const result = await host.call("thread/start", { cwd: host.project, model: "gpt-5.2-codex" })
      const thread = result.thread as Record<string, unknown>
      expect(thread.id).toBeTypeOf("string")
      await host.call("turn/start", { threadId: thread.id, input: [{ type: "text", text: "fixture", text_elements: [] }] })
      await waitFor(async () => host.messages.some(m => m.method === "turn/completed"), 25_000, "Codex loopback turn")
      expect(host.modelInputs.length).toBeGreaterThan(0)
      const fork = await host.call("thread/fork", { threadId: thread.id, excludeTurns: true })
      expect((fork.thread as Record<string, unknown>).id).not.toBe(thread.id)
      const spawned = new Set<string>()
      host.responder = input => {
        const lastUser = (input.input as Record<string, unknown>[]).filter(item => item.role === "user").at(-1)
        const id = JSON.stringify(lastUser).includes('child fixture') ? "child" : "parent"
        if (spawned.size < 2 && !spawned.has(id)) {
          spawned.add(id)
          return [{ type: "function_call", id: "fc_spawn_" + spawned.size, call_id: "call_spawn_" + spawned.size, namespace: "multi_agent_v1", name: "spawn_agent", arguments: JSON.stringify({ message: "child fixture" }) }]
        }
        return []
      }
      await host.call("turn/start", { threadId: thread.id, input: [{ type: "text", text: "spawn fixture", text_elements: [] }] })
      await waitFor(async () => (readFileSync(capture, "utf8").match(/"SubagentStart"/g) ?? []).length >= 2, 15000, "native nested child hooks")
      const events = readFileSync(capture, "utf8").trim().split("\n").map(line => JSON.parse(line))
      const children = events.filter(event => event.hook_event_name === "SubagentStart")
      expect(children).toHaveLength(2)
      const first = (await host.call("thread/read", { threadId: children[0].agent_id, includeTurns: false })).thread as Record<string, unknown>
      const nested = (await host.call("thread/read", { threadId: children[1].agent_id, includeTurns: false })).thread as Record<string, unknown>
      expect(first.parentThreadId).toBe(thread.id)
      expect(nested.parentThreadId).toBe(first.id)
      expect(nested.sessionId).toBe(thread.id)
      expect(children[1].session_id).toBe(thread.id)
      expect(nested.id).not.toBe(nested.sessionId)
      await waitFor(async () => ((await host.call("thread/read", { threadId: first.id, includeTurns: false })).thread as { status: { type: string } }).status.type === "idle", 10000, "child idle")
      host.responder = () => []
      await host.call("turn/start", { threadId: first.id, input: [{ type: "text", text: "direct child user prompt", text_elements: [] }] })
      await waitFor(async () => readFileSync(capture, "utf8").includes("direct child user prompt"), 10000, "child prompt hook")
      const childPrompt = JSON.parse(readFileSync(capture, "utf8").split("\n").find(line => line.includes("direct child user prompt"))!)
      expect(childPrompt.session_id).toBe(thread.id)
      expect(childPrompt.agent_id).toBe(first.id)
    } finally { await host.close() }
  }, 60000)
  it("preserves configuration and one enrollment through reinstalls and aliases, refusing copied stores", async () => {
    const host = new NativeHost(), server = await startServer()
    try {
      await host.open(); host.disableHooks = true
      if (process.platform !== "win32") {
        const discoveryPath = join(host.home, process.platform === "darwin" ? "Applications/Codex.app/Contents/Resources/codex" : ".local/bin/codex")
        mkdirSync(dirname(discoveryPath), { recursive: true })
        symlinkSync(codexBinary()!, discoveryPath)
        host.env.CODEX_BIN = undefined
      }
      appendFileSync(join(host.codexHome, "config.toml"), '\n# foreign comment retained\n[mcp_servers.foreign]\ncommand = "unused-fixture-command"\nenabled = false\n')
      await host.install(server.baseUrl)
      const config = readFileSync(join(host.codexHome, "config.toml"), "utf8")
      expect(config).toContain("# foreign comment retained")
      // LLD 13 §7.2: the post-turn compaction share, in MASP's own block at the head of the file (a top-level key).
      expect(config.startsWith("# BEGIN MASP MANAGED SETTINGS\nmodel_post_turn_compact_threshold_percent = 50\n# END MASP MANAGED SETTINGS\n")).toBe(true)
      const args = ["setup", "--platform", "codex", "--server", server.baseUrl, "--no-service", "--no-watch"]
      const run = (env = host.env, extra: string[] = []) => runNode(installedCli(host.home), [...args, ...extra], env, host.home)
      const repeated = await Promise.all([run(), run()])
      expect(repeated.some(r => r.code === 0)).toBe(true)
      expect(readFileSync(join(host.codexHome, "config.toml"), "utf8")).toBe(config)
      const registry = join(host.home, ".masp/codex/stores")
      expect(readdirSync(registry).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))).toHaveLength(1)
      if (process.platform !== "win32") {
        const enrolled = JSON.parse(readFileSync(join(registry, host.storeID + ".json"), "utf8"))
        expect(enrolled.binary).toContain(process.platform === "darwin" ? "Codex.app/Contents/Resources/codex" : ".local/bin/codex")
      }
      const alias = join(host.home, "codex-alias")
      symlinkSync(host.codexHome, alias, process.platform === "win32" ? "junction" : "dir")
      expect((await run({ ...host.env, CODEX_HOME: alias, CODEX_SQLITE_HOME: alias }, ["--plan"])).code).toBe(0)
      const clone = join(host.home, "codex-clone")
      mkdirSync(clone)
      cpSync(join(host.codexHome, "config.toml"), join(clone, "config.toml"))
      const copied = await run({ ...host.env, CODEX_HOME: clone, CODEX_SQLITE_HOME: clone }, ["--plan"])
      expect(copied.code).not.toBe(0)
      expect(copied.err).toContain("CODEX_STORE_ENROLLMENT_REQUIRED")
      expect(readFileSync(join(host.codexHome, "config.toml"), "utf8")).toBe(config)
    } finally { await host.close(); await server.stop() }
  }, 60000)
})
