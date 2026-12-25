import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"
import { afterAll, beforeAll, expect, it } from "vitest"
import { freePort, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { find, manifest, ruleFile, skillFile, upload, type Who } from "../helpers/library.js"

// LLD 17 §8.2 and §8.5 on the real server and the real CLI (I119, approved by the owner on 2026-12-24): search by
// meaning is optional, installed apart, and never required. `masp embed install` installs the runtime with npm into the
// data directory and fetches the model once, each file checked against its SHA-256. Nothing here reaches beyond
// 127.0.0.1 and no model is kept in the repository: a loopback npm registry serves a stand-in for the runtime (the same
// two exports MASP uses, made when the test runs), and a loopback folder serves stand-in weights (a small table of
// words) under a manifest of their own. What is proved is MASP's part: the install, the checksum, the load from the
// data directory with remote models off, the vectors made in the background, the two channels fused, and the fall back
// to words when the package is not there.
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
const SPACE = "C:/src/i119"
const NOTE = "rules and skills: search by words only; the embedding for search by meaning is not installed"
const PACKAGE = "@huggingface/transformers", VERSION = "4.3.2", MODEL = "fixture/tiny", REVISION = "1".repeat(40)
// The stand-in runtime: `env` and `pipeline`, as MASP calls them. It refuses to load while remote models are allowed,
// reads its weights from the folder MASP names, and turns a text into the counts of the ideas its words stand for.
const RUNTIME = `const fs = require("fs"), path = require("path")
const env = { allowRemoteModels: true, allowLocalModels: true, localModelPath: "" }
async function pipeline(task, model, options) {
  if (task !== "feature-extraction" || env.allowRemoteModels !== false) throw new Error("remote models must be off")
  const weights = JSON.parse(fs.readFileSync(path.join(env.localModelPath, ...model.split("/"), "weights.json"), "utf8"))
  return async (texts) => ({ tolist: () => texts.map((text) => {
    const v = new Array(weights.dims).fill(0)
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) || []) if (weights.words[word] !== undefined) v[weights.words[word]] += 1
    const norm = Math.hypot(...v) || 1
    return v.map((x) => x / norm)
  }) })
}
module.exports = { env, pipeline }
`
const WEIGHTS = JSON.stringify({ dims: 6, words: { ship: 0, publish: 0, publishing: 0, release: 0, tag: 1, tagging: 1, releasing: 2, backup: 3, backing: 3, restore: 3, restoring: 3, database: 3, db: 3, credential: 4, secret: 4, password: 4 } })
const CONFIG = JSON.stringify({ model_type: "fixture" })

// One file as an npm tarball: a ustar archive under `package/`, gzipped.
function tarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = []
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text), head = Buffer.alloc(512)
    head.write(`package/${name}`, 0)
    head.write("0000644\0", 100); head.write("0000000\0", 108); head.write("0000000\0", 116)
    head.write(body.length.toString(8).padStart(11, "0") + "\0", 124)
    head.write("00000000000\0", 136); head.write("        ", 148); head.write("0", 156); head.write("ustar\0" + "00", 257)
    head.write([...head].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148)
    blocks.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

let server: RunningServer
let fixture: Server
let agent: Who
let work: string
let tamper = false
const asked: string[] = []
const base = () => server.baseUrl
const origin = () => `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`
const hub = () => asked.filter((url) => url.startsWith("/hub/")).length
const health = async () => (await (await fetch(base() + "/healthz")).json() as { search: string }).search
const cli = async (...args: string[]) => {
  // npm settings of whoever runs the tests are left out, whatever their case: the cache and the user file are the test's own.
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)))
  const env = { ...own, MASP_DATA_DIR: server.dataDir, MASP_SERVER: base(), npm_config_cache: join(work, "npm-cache"), npm_config_userconfig: join(work, "npmrc"), npm_config_update_notifier: "false" }
  try { const r = await promisify(execFile)(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: 240_000, windowsHide: true }); return { code: 0, out: r.stdout + r.stderr } }
  catch (e) { const err = e as { code: number; stdout: string; stderr: string }; return { code: err.code, out: err.stdout + err.stderr } }
}
const install = () => cli("embed", "install", "--manifest", join(work, "manifest.json"), "--registry", `${origin()}/npm/`, "--weights", `${origin()}/hub`)
const ask = async (body: Record<string, unknown>) => { await manifest(agent, [], true); return (await find(agent, body)).body }
const sha = (text: string) => createHash("sha256").update(text).digest("hex")

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "masp-i119-"))
  writeFileSync(join(work, "npmrc"), "")
  const tgz = tarball({ "package.json": JSON.stringify({ name: PACKAGE, version: VERSION, main: "index.js" }), "index.js": RUNTIME })
  fixture = createServer((req, res) => {
    const url = decodeURIComponent(req.url ?? "")
    asked.push(url)
    const send = (body: string | Buffer, type = "application/json") => { res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(body) }); res.end(body) }
    if (url === `/npm/${PACKAGE}`) return send(JSON.stringify({ name: PACKAGE, "dist-tags": { latest: VERSION }, versions: { [VERSION]: { name: PACKAGE, version: VERSION, main: "index.js", dist: { tarball: `${origin()}/npm/tarball/runtime-${VERSION}.tgz`, integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}`, shasum: createHash("sha1").update(tgz).digest("hex") } } } }))
    if (url === `/npm/tarball/runtime-${VERSION}.tgz`) return send(tgz, "application/octet-stream")
    if (url === `/hub/${MODEL}/resolve/${REVISION}/weights.json`) return send(tamper ? WEIGHTS.replace('"ship":0', '"ship":5') : WEIGHTS)
    if (url === `/hub/${MODEL}/resolve/${REVISION}/config.json`) return send(CONFIG)
    res.writeHead(404); res.end("{}")
  })
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve))
  writeFileSync(join(work, "manifest.json"), JSON.stringify({ package: PACKAGE, version: VERSION, model: MODEL, revision: REVISION, dims: 6, dtype: "q8", files: [{ path: "config.json", sha256: sha(CONFIG), size: CONFIG.length }, { path: "weights.json", sha256: sha(WEIGHTS), size: WEIGHTS.length }] }))

  server = await startServer({ dataDir: join(work, "data"), port: await freePort(), env: { MASP_EMBED_RETRY_S: "1" } })
  agent = { base: base(), platform: "claude-code", agent: await registerAgent(base(), "claude-code", "i119-claude", SPACE) }
  expect((await upload(agent, [
    { kind: "skill", scope: "space", key: "i119-release", text: skillFile("i119-release", "# Releasing\n\n## Tagging\nCreate the tag for the version.\n\n## Publishing\nRun the dry run first, then publish.\n") },
    { kind: "skill", scope: "space", key: "i119-db", text: skillFile("i119-db", "# Database\n\n## Backing up\nTake a backup before a migration.\n\n## Restoring\nRestore from the last backup.\n") },
    { kind: "rule", scope: "space", key: "secrets/never-in-messages", text: ruleFile("Never in messages", 'when:\n  commands: ["curl *"]', "A credential goes through the secret tools only.") },
  ])).body.results).toMatchObject([{ outcome: "current" }, { outcome: "current" }, { outcome: "proposed" }])
  for (const r of (await asOwner(base(), "/v1/rules")).body.rules as { id: string }[]) expect((await asOwner(base(), `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)
}, 120_000)
afterAll(async () => {
  await server?.stop()
  await new Promise<void>((resolve) => fixture?.close(() => resolve()) ?? resolve())
  if (work) rmSync(work, { recursive: true, force: true })
})

it("I119: with no embedding, search runs on words, and a file that is not the one the manifest names installs nothing", async () => {
  expect(await health()).toBe("words")
  expect((await cli("doctor", "--server", base())).out).toContain(NOTE)
  expect((await cli("embed", "status")).out).toContain("Search by meaning is not installed")
  // Words find what is named, and nothing for a question in other words.
  expect(await ask({ path: "skills", query: "publish" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i119-release/publishing" } })
  const other = await ask({ path: "skills", query: "ship it" })
  expect(other).toMatchObject({ kind: "search", confident: false, paths: [] })
  expect(other.section).toBeUndefined()

  // The weights are not the file the manifest names: the install stops, and nothing of the model is written.
  tamper = true
  const refused = await install()
  tamper = false
  expect(refused.code, refused.out).toBe(1)
  expect(refused.out).toContain("weights.json is not the file the manifest names (checksum mismatch)")
  expect(existsSync(join(server.dataDir, "embed", "installed.json"))).toBe(false)
  expect(existsSync(join(server.dataDir, "embed", "models"))).toBe(false)
  await new Promise((r) => setTimeout(r, 2_500))
  expect(await health()).toBe("words")
}, 300_000)

it("I119: `masp embed install` installs the runtime with npm into the data directory and fetches the weights once, checked; search then runs on both channels, fused", async () => {
  const before = hub()
  const done = await install()
  expect(done.code, done.out).toBe(0)
  expect(done.out).toContain(`✓ ${PACKAGE}@${VERSION}`)
  expect(done.out).toContain("2 files, 2 fetched, each checked against its SHA-256")
  // npm asked the registry it was given for the package and its tarball, and the runtime is in the data directory.
  expect(asked).toContain(`/npm/${PACKAGE}`)
  expect(asked, asked.join(" | ")).toContain(`/npm/tarball/runtime-${VERSION}.tgz`)
  expect(existsSync(join(server.dataDir, "embed", "node_modules", "@huggingface", "transformers", "index.js"))).toBe(true)
  expect(existsSync(join(server.dataDir, "embed", "models", "fixture", "tiny", "weights.json"))).toBe(true)
  expect(hub() - before).toBe(2)
  // npm kept what it fetched in the cache it was given, not in the cache of whoever runs the test.
  expect(existsSync(join(work, "npm-cache", "_cacache"))).toBe(true)
  // A second install fetches no weight again.
  const again = await install()
  expect(again.code, again.out).toBe(0)
  expect(again.out).toContain("2 files, 0 fetched")
  expect(hub() - before).toBe(2)
  expect((await cli("embed", "status")).out).toContain(`Search by meaning is installed: ${PACKAGE}@${VERSION}, ${MODEL}`)

  // The running MainSpace picks it up with no restart, and doctor no longer says words only.
  await waitFor(async () => (await health()) === "meaning", 20_000, "the running server found the embedding")
  expect((await cli("doctor", "--server", base())).out).not.toContain(NOTE)
  const quiet = asked.length

  // A question whose words match nothing is found by meaning, once the vectors are made in the background.
  await waitFor(async () => (await ask({ path: "skills", query: "ship it" })).section?.path === "skills/i119-release/publishing", 20_000, "the section found by meaning")
  expect(await ask({ path: "skills", query: "ship it" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i119-release/publishing", text: expect.stringContaining("Run the dry run first") } })
  // Both channels name the same section: served as text, and the same order every time.
  const fused = await ask({ path: "skills", query: "tag the release" })
  expect(fused).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i119-release/tagging" } })
  expect((fused.paths as { path: string }[]).map((p) => p.path)).toContain("skills/i119-release/publishing")
  expect(await ask({ path: "skills", query: "tag the release" })).toEqual(fused)
  // Inside one skill only, and a rule by meaning: "password" is in no rule's words.
  expect(await ask({ path: "skills/i119-db", query: "ship it" })).toMatchObject({ kind: "search", confident: false, paths: [] })
  expect(await ask({ path: "rules", query: "password" })).toMatchObject({ kind: "search", rules: [{ path: "rules/secrets/never-in-messages" }] })
  // What words find is still found, and a question about nothing here finds nothing.
  expect(await ask({ path: "skills", query: "publish" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i119-release/publishing" } })
  expect(await ask({ path: "skills", query: "zebra" })).toMatchObject({ kind: "search", confident: false, paths: [] })
  // No query left the machine: nothing was asked of the registry or of the weights' source by any search.
  expect(asked.length).toBe(quiet)
}, 300_000)

it("I119: with the package removed, search falls back to words and doctor says so", async () => {
  const { dataDir } = server
  const port = Number(new URL(base()).port)
  await server.stop()
  rmSync(join(dataDir, "embed"), { recursive: true, force: true })
  server = await startServer({ dataDir, port, env: { MASP_EMBED_RETRY_S: "1" } })
  agent = { ...agent, base: base() }
  expect(await health()).toBe("words")
  await new Promise((r) => setTimeout(r, 2_500))
  expect(await health()).toBe("words")
  expect((await cli("doctor", "--server", base())).out).toContain(NOTE)
  expect(await ask({ path: "skills", query: "publish" })).toMatchObject({ kind: "search", confident: true, section: { path: "skills/i119-release/publishing" } })
  const other = await ask({ path: "skills", query: "ship it" })
  expect(other).toMatchObject({ kind: "search", confident: false, paths: [] })
  expect(other.section).toBeUndefined()
}, 120_000)
