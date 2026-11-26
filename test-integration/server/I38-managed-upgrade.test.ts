import { expect, it } from "vitest"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { createHash } from "node:crypto"
import Database from "better-sqlite3"
import { fixtureHome, localRegistry, configureRegistry, executionCopy, versionedRelease, seedPreviousRuntime, installedCli, cleanupHome, runNode, VERSION } from "../helpers/universal.js"
import { freePort, registerBody, waitFor } from "../helpers/server.js"
import { universalOpenCode } from "../harness/opencode.js"

// POSIX runs are explicitly enrolled only on a disposable native runner user.
it.skipIf(process.platform !== "win32" && process.env.MASP_NATIVE_SERVICES !== "1")("I38: paired upgrade refuses the wrong PID, serializes changes, preserves state and resumes a failed config commit", async () => {
  const { home, env } = fixtureHome()
  const previousVersion = VERSION + "-fixture.1"
  const old = versionedRelease(home, previousVersion)
  seedPreviousRuntime(home, old)
  const registry = await localRegistry(home, old)
  configureRegistry(home, env, registry.url)
  const oc = universalOpenCode(home, env)
  const oldInstaller = join(old.find(item => item.name.endsWith("masp-adapter"))!.source, "dist/cli.js")
  const newInstaller = executionCopy(home)
  const data = join(home, ".masp")
  const port = await freePort(), origin = `http://127.0.0.1:${port}`
  const call = (file: string, args: string[]) => runNode(file, args, env, home)
  const journal = () => JSON.parse(readFileSync(join(data, "install/operation.json"), "utf8")) as { phase: string; backup?: string; error?: string }
  let unrelated: ReturnType<typeof spawn> | undefined
  let pending: Promise<unknown> | undefined
  try {
    const setup = await call(oldInstaller, ["setup", "--server", origin, "--no-watch"])
    expect(setup, setup.err).toMatchObject({ code: 0 })
    const response = await fetch(origin + "/v1/agents", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + readFileSync(join(data, "adapter-opencode.key"), "utf8").trim() }, body: JSON.stringify(registerBody({ title: "I38 retained", host_session_id: "ses_I38_retained" })) })
    expect(response.status).toBe(201)
    await response.json()
    const before = new Database(join(data, "masp.db"), { readonly: true })
    const originalEvents = before.prepare("SELECT * FROM event ORDER BY seq").all()
    const originalAgents = before.prepare("SELECT id FROM agent ORDER BY id").all()
    before.close()
    const keys = Object.fromEntries(readdirSync(data).filter(name => name.endsWith(".key")).map(name => [name, createHash("sha256").update(readFileSync(join(data, name))).digest("hex")]))

    unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" })
    const pidfile = join(data, "masp.pid"), realPid = readFileSync(pidfile, "utf8")
    try {
      writeFileSync(pidfile, String(unrelated.pid))
      const wrong = await call(newInstaller, ["upgrade", "--server", origin, "--no-watch"])
      expect(wrong.code).toBe(1)
      expect(wrong.err).toMatch(/identify.*MainSpace|requested port/i)
      expect(unrelated.exitCode).toBeNull()
      expect((await (await fetch(origin + "/healthz")).json()).version).toBe(previousVersion)
    } finally { writeFileSync(pidfile, realPid) }

    // A different live actor owns the installer lock; the candidate must not steal it.
    const lockPath = join(data, "install/lock")
    const fs = await import("node:fs")
    fs.mkdirSync(lockPath)
    writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ pid: process.pid }))
    try {
      const concurrent = await call(newInstaller, ["upgrade", "--server", origin, "--no-watch", "--resume"])
      expect(concurrent.code).toBe(1)
      expect(concurrent.err).toContain("Installer locked")
    } finally { fs.rmSync(lockPath, { recursive: true }) }

    // Force a real preimage race while the upgrader is waiting for the service
    // shutdown/backup phase, then keep that user edit across the failed commit.
    let earlyResult: Awaited<ReturnType<typeof call>> | undefined
    const upgrading = call(newInstaller, ["upgrade", "--server", origin, "--no-watch", "--resume"]).then(result => { earlyResult = result; return result })
    pending = upgrading
    await waitFor(async () => Boolean(earlyResult) || ["stopping", "backed_up", "server_ready"].includes(journal().phase), 65_000, "upgrade stop phase")
    if (earlyResult) throw new Error("Upgrade exited before stop phase: " + earlyResult.err + earlyResult.out)
    writeFileSync(oc.configFile, readFileSync(oc.configFile, "utf8") + "\n// I38 concurrent user edit\n")
    const failed = await upgrading
    pending = undefined
    expect(failed.code, failed.out + failed.err).toBe(1)
    expect(failed.err).toMatch(/Configuration changed|Configuration conflict/)
    expect(readFileSync(oc.configFile, "utf8")).toContain("I38 concurrent user edit")
    const interrupted = journal()
    expect(interrupted.backup).toBeTruthy()
    expect(resolve(interrupted.backup!).startsWith(resolve(data) + sep)).toBe(false)
    expect(existsSync(join(interrupted.backup!, "data/masp.db"))).toBe(true)
    expect(existsSync(join(interrupted.backup!, "data/runtime"))).toBe(false)   // installed releases are reinstallable; a backup holds data, keys and state
    expect(readdirSync(join(interrupted.backup!, "artifacts")).some(name => name.endsWith(".tgz"))).toBe(true)
    const resume = await call(newInstaller, ["upgrade", "--server", origin, "--no-watch", "--resume"])
    expect(resume, resume.err).toMatchObject({ code: 0 })
    expect(journal().phase).toBe("committed")
    expect((await (await fetch(origin + "/healthz")).json()).version).toBe(VERSION)
    expect(readFileSync(oc.configFile, "utf8")).toContain("I38 concurrent user edit")
    const after = new Database(join(data, "masp.db"), { readonly: true })
    try {
      expect(after.prepare("SELECT id FROM agent ORDER BY id").all()).toEqual(originalAgents)
      const events = after.prepare("SELECT * FROM event ORDER BY seq").all()
      expect(events.slice(0, originalEvents.length)).toEqual(originalEvents)
      expect(after.pragma("quick_check")).toEqual([{ quick_check: "ok" }])
    } finally { after.close() }
    for (const [name, hash] of Object.entries(keys)) expect(createHash("sha256").update(readFileSync(join(data, name))).digest("hex")).toBe(hash)
    expect((await call(installedCli(home), ["doctor"])).code).toBe(0)
  } finally {
    registry.resume()
    await pending?.catch(() => {})
    unrelated?.kill()
    await registry.close()
    await cleanupHome(home, env)
  }
}, 300_000)
