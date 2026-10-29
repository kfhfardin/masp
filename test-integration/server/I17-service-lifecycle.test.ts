import { afterAll, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { freePort, waitFor } from "../helpers/server.js"

// Runs on whichever OS the test runs on. Everything is redirected to a temp home so no real startup entry,
// launchd agent or systemd unit is touched: HOME/USERPROFILE, APPDATA (Windows), XDG_CONFIG_HOME (Linux).
// On Linux the systemd user instance may be unavailable in CI; the test then expects install to report failure.
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
const home = mkdtempSync(join(tmpdir(), "masp-svc-"))
const env: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "AppData", "Roaming"),
  XDG_CONFIG_HOME: join(home, ".config"),
  MASP_DATA_DIR: join(home, ".masp"),
}
mkdirSync(env.APPDATA!, { recursive: true })

const masp = (...args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() }
  } catch (e) {
    const err = e as { status: number; stdout: string }
    return { code: err.status, out: (err.stdout ?? "").trim() }
  }
}

const startupArtifacts = () => [
  join(env.APPDATA!, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "MASP MainSpace.vbs"),
  join(home, "Library", "LaunchAgents", "dev.masp.mainspace.plist"),
  join(env.XDG_CONFIG_HOME!, "systemd", "user", "masp.service"),
].filter(existsSync)

afterAll(() => {
  masp("service", "uninstall")
  rmSync(home, { recursive: true, force: true })
})

it("I17: service install starts MainSpace at logon and uninstall removes every trace", async () => {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  expect(masp("service", "status").out).toBe("not installed")

  const install = masp("service", "install", "--port", String(port))
  if (install.code !== 0 && process.platform === "linux" && /systemctl|dbus|Failed to connect/i.test(install.out)) {
    // No systemd user session on this runner; the code path that reports it is what we can verify here.
    expect(install.out).toMatch(/✗/)
    return
  }
  expect(install.code).toBe(0)
  expect(startupArtifacts()).toHaveLength(1)
  await waitFor(() => fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false), 15_000, "service to answer")
  expect(masp("service", "status").out).toBe("running")
  expect(existsSync(join(home, ".masp", "masp.pid"))).toBe(true)

  expect(masp("service", "uninstall").code).toBe(0)
  await waitFor(() => fetch(`${base}/healthz`).then(() => false).catch(() => true), 10_000, "service to stop")
  expect(masp("service", "status").out).toBe("not installed")
  expect(startupArtifacts()).toHaveLength(0)
}, 60_000)
