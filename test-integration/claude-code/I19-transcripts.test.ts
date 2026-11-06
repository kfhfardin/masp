// What only Claude Code has: transcript files. The generic backfill duty (I10, I13) proves "all history, oldest
// first, linked" on every harness; this proves the file rules the Claude Code docs only partly state, in the
// record shapes verified on 2.1.308 (LLD §8.5), so a format change fails here and nowhere else.
import { afterAll, beforeAll, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentSideGet, get, startServer, installCredentials, type RunningServer } from "../helpers/server.js"

const HOOK = join(process.cwd(), "packages", "adapter", "dist", "adapters", "claude-code", "hook.js")
const skip = !existsSync(HOOK)
let server: RunningServer
let home: string
let projects: string
let env: NodeJS.ProcessEnv

const T0 = Date.parse("2026-09-23T20:03:29.609Z")
const iso = (ms: number) => new Date(ms).toISOString()
const user = (cwd: string, at: number, version = "2.1.281", extra = "") =>
  `{"parentUuid":null,"isSidechain":false,"type":"user","uuid":"u","timestamp":"${iso(at)}","cwd":${JSON.stringify(cwd)},"sessionId":"x","version":"${version}","gitBranch":"main","entrypoint":"cli"${extra},"message":{"role":"user","content":"hi"}}`
const assistant = (at: number, model: string) => `{"type":"assistant","uuid":"a","timestamp":"${iso(at)}","message":{"model":"${model}","role":"assistant","content":[]}}`
const aiTitle = (t: string) => `{"type":"ai-title","aiTitle":${JSON.stringify(t)},"sessionId":"x"}`
const customTitle = (t: string) => `{"type":"custom-title","customTitle":${JSON.stringify(t)},"sessionId":"x"}`

function write(relPath: string, lines: string[], mtime?: number) {
  const p = join(projects, relPath)
  mkdirSync(join(p, ".."), { recursive: true })
  writeFileSync(p, lines.join("\n") + (lines.length ? "\n" : ""))
  if (mtime !== undefined) utimesSync(p, new Date(mtime), new Date(mtime))
}

const backfill = () => execFileSync(process.execPath, [HOOK, "--backfill"], { env, stdio: "ignore", timeout: 60_000, windowsHide: true })
const marker = () => JSON.parse(readFileSync(join(home, ".masp", "claude-code", "backfill.json"), "utf8")) as { scanned: number; enqueued: number }
// As the Claude Code adapter: the transcript titles it reports reach agent-side callers only (privacy P1).
const rows = async () => (await agentSideGet(server.baseUrl, "/v1/agents?platform=claude-code&limit=100", "claude-code")).json.agents as {
  host_session_id: string; kind: string; parent_agent_id: string | null; title: string | null; directory: string; host_version: string
  model: { providerID: string; id: string } | null; host_created_at: number; host_updated_at: number; origin: string
}[]

beforeAll(async () => {
  if (skip) return
  server = await startServer()
  home = mkdtempSync(join(tmpdir(), "masp-cc19-"))
  installCredentials(server.baseUrl, home, "claude-code")
  projects = join(home, ".claude", "projects")
  env = { ...process.env, HOME: home, USERPROFILE: home, MASP_DATA_DIR: join(home, ".masp"), CLAUDE_CONFIG_DIR: join(home, ".claude"), MASP_SERVER: server.baseUrl }
  const A = "C:\\w\\projA", B = "C:\\w\\projB"
  const old = Date.now() - 3_600_000
  // project A: a generated title; a renamed session (custom beats ai); its set-aside copies; an empty session; one subagent
  write("C--w-projA/s1.jsonl", [user(A, T0), assistant(T0 + 1500, "claude-opus-5"), aiTitle("Generated title")], old)
  write("C--w-projA/s2.jsonl", [`{"type":"mode","mode":"normal"}`, user(A, T0 + 60_000, "2.1.304"), aiTitle("Generated"), customTitle("Custom wins"), `{"type":"system","timestamp":"${iso(T0 + 900_000)}"}`], old)
  write("C--w-projA/s2.orphaned-1793000000-ab12.jsonl", [user(A, T0 + 60_000), aiTitle("orphaned copy")], old)
  write("C--w-projA/s3.jsonl.superseded-1793000000", [user(A, T0 + 70_000)], old)
  write("C--w-projA/empty.jsonl", [`{"type":"mode","mode":"normal"}`, `{"type":"last-prompt","lastPrompt":"x"}`], old)
  write("C--w-projA/s1/subagents/agent-a019f1f07beac46fc.jsonl", [`{"parentUuid":null,"isSidechain":true,"agentId":"a019f1f07beac46fc","type":"user","timestamp":"${iso(T0 + 5_000)}","cwd":${JSON.stringify(A)},"sessionId":"s1","version":"2.1.281","message":{"role":"user","content":"research"}}`], old)
  // project B: one session
  write("C--w-projB/s4.jsonl", [user(B, T0 + 120_000, "2.1.293"), assistant(T0 + 121_000, "claude-sonnet-5-5")], old)
}, 60_000)

afterAll(async () => {
  if (skip) return
  await server.stop()
  rmSync(home, { recursive: true, force: true })
})

it.skipIf(skip)("I19: transcript rules: skips set-aside and empty files, custom title beats generated, fields from the records, incremental rescans", async () => {
  backfill()
  const first = await rows()
  const by = (id: string) => first.find((a) => a.host_session_id === id)
  expect(first.map((a) => a.host_session_id).sort()).toEqual(["a019f1f07beac46fc", "s1", "s2", "s4"])   // no orphaned, superseded or empty

  expect(by("s1")).toMatchObject({ kind: "thread", origin: "backfill", title: "Generated title", directory: "C:\\w\\projA", host_version: "2.1.281", model: { providerID: "anthropic", id: "claude-opus-5" }, host_created_at: T0, host_updated_at: T0 + 1500 })
  expect(by("s2")).toMatchObject({ title: "Custom wins", host_version: "2.1.304", host_created_at: T0 + 60_000, host_updated_at: T0 + 900_000, model: null })
  expect(by("s4")).toMatchObject({ directory: "C:\\w\\projB", host_version: "2.1.293", model: { providerID: "anthropic", id: "claude-sonnet-5-5" } })
  expect(by("a019f1f07beac46fc")).toMatchObject({ kind: "subagent", parent_agent_id: expect.stringMatching(/^agt_/), directory: "C:\\w\\projA" })
  expect(by("a019f1f07beac46fc")!.parent_agent_id).toBe((await get(server.baseUrl, `/v1/agents?platform=claude-code&limit=100`)).json.agents.find((a: { host_session_id: string }) => a.host_session_id === "s1").agent_id)
  expect(marker()).toMatchObject({ scanned: 5, enqueued: 4 })   // 5 candidate files opened (empty.jsonl among them), 4 worth registering

  // Second run: nothing newer than the last scan, so no file is opened and nothing changes.
  backfill()
  expect(marker()).toMatchObject({ scanned: 0, enqueued: 0 })
  expect((await rows()).length).toBe(4)

  // A new transcript appears: only it is opened.
  write("C--w-projB/s5.jsonl", [user("C:\\w\\projB", Date.now() - 1000, "2.1.308")])
  backfill()
  expect(marker()).toMatchObject({ scanned: 1, enqueued: 1 })
  expect((await rows()).map((a) => a.host_session_id).sort()).toEqual(["a019f1f07beac46fc", "s1", "s2", "s4", "s5"])
}, 60_000)
