#!/usr/bin/env node
import { DEFAULT_SERVER } from "@masp/shared"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadCatalog, Platform } from "./catalog.js"
import { doctor, hostApprovals, install, setEnabled, type Options } from "./install/coordinator.js"
import { dataDir, readState } from "./install/state.js"
import { launch } from "./install/process.js"
import { checkHeldMessages, checkInvitations, checkShareNotices, checkTypedCodes, checkUsageWarnings, notifyEnabled, setNotify, sweepUsage } from "./notify/worker.js"
import { showNotice } from "./notify/desktop.js"
import { portIdle, portRound } from "./port/worker.js"
import { folderRound, newFolderWatch } from "./library/watch.js"
import { openDashboard } from "./dashboard.js"

const usage = `masp-adapter [setup|upgrade|reconcile|doctor|dashboard|watch|enable <platform>|disable <platform>|notify [on|off]|port|folders]
  --server <origin> --platform opencode|claude-code|codex --plan --no-service --no-watch|--watch
  --claude-transport http|relay --codex-compact <percent|off> --permissions standing|ask --resume --json --no-open
Installation and credentials use MASP_DATA_DIR (default ~/.masp).
dashboard opens the local dashboard already signed in (a one-time link; --no-open prints it instead). An interactive
setup or upgrade opens it when it finishes; --no-open skips that.
Claude uses the local recovery relay by default; --claude-transport http retains direct HTTP.
notify checks once for new subspace invitations and token-usage warnings and shows a local desktop notice; the watcher
does this every few seconds. notify on|off turns the notices on or off. A notice never answers an invitation.
folders runs the folder watch for three seconds (--for <seconds> for longer): the rule and skill folders of every open
session are catalogued when a file in them changed outside a tool call; the watcher does this all the time.
port runs one round of the MASP Port: it starts the Port sessions and the wakes MainSpace has for this machine's hosts and
waits for them to end; the watcher does this every two seconds.`

class UsageError extends Error {}

function printInstall(result: Awaited<ReturnType<typeof install>>, json: boolean): void {
  if (json || !process.stdout.isTTY || !result.state) { console.log(JSON.stringify(result, null, 2)); return }
  const state = result.state
  console.log(`\nMASP ${state.version} — ${result.code === 0 ? "setup complete" : "setup needs attention"}`)
  const labels: Record<string, string> = { opencode: "OpenCode", "claude-code": "Claude Code", codex: "Codex" }
  for (const [platform, host] of Object.entries(state.hosts)) {
    if (host.status === "not_installed") continue
    const status = host.status === "configured_pending_activation" ? "configured" : host.status.replaceAll("_", " ")
    console.log(`  ${labels[platform] ?? platform}: ${status}`)
  }
  console.log(`\nYour dashboard: ${state.server} (masp-adapter dashboard opens it signed in)`)
  console.log("Next, once per host:")
  const configured = (p: string) => { const s = state.hosts[p as keyof typeof state.hosts]?.status; return s === "configured_pending_activation" || s === "ready_to_configure" }
  if (configured("opencode")) console.log("  OpenCode: open a session; the plugin reloads by itself.")
  if (configured("claude-code")) console.log("  Claude Code: new sessions are ready; in a session that was already open, run /mcp and reconnect masp.")
  if (configured("codex")) console.log("  Codex: when Codex asks, review and trust the MASP hooks (or run /hooks in a thread).")
  console.log('Then ask any agent: "Which MASP agents are available?"')
  console.log("Your app will ask for participation consent when you first join a room. No per-host setup commands are needed.\n")
}

async function main(args: string[]): Promise<number> {
  if (args.includes("--help") || args[0] === "help") { console.log(usage); return 0 }
  const catalog = loadCatalog()
  if (args[0] === "--version") { console.log(catalog.version); return 0 }
  const values = new Map<string, string>()
  const switches = new Set<string>()
  const valueFlags = new Set(["--server", "--platform", "--claude-transport", "--codex-compact", "--permissions", "--wait", "--for"])
  const flagFlags = new Set(["--plan", "--no-service", "--no-watch", "--watch", "--resume", "--json", "--no-open", "--yes"])
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (valueFlags.has(arg)) {
      const value = args[++i]
      if (!value || value.startsWith("--")) throw new UsageError(`Missing value for ${arg}`)
      values.set(arg, value)
    } else if (flagFlags.has(arg)) switches.add(arg)
    else if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}`)
    else positional.push(arg)
  }
  const command = positional[0] ?? "setup"
  if (positional.length > (command === "enable" || command === "disable" || command === "notify" ? 2 : 1)) throw new UsageError("Unexpected positional argument")
  const data = dataDir()
  const state = readState(data)
  let origin: URL
  try { origin = new URL(values.get("--server") ?? state?.server ?? process.env.MASP_SERVER ?? DEFAULT_SERVER) } catch { throw new UsageError("Invalid server origin") }
  if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new UsageError("Server must be an HTTP(S) origin without embedded credentials")
  const parsePlatform = (value: string | undefined) => { const parsed = Platform.safeParse(value); if (!parsed.success) throw new UsageError("Platform must be opencode, claude-code or codex"); return parsed.data }
  const platform = values.has("--platform") ? parsePlatform(values.get("--platform")) : undefined
  const transport = values.get("--claude-transport") ?? state?.transport ?? "relay"
  if (transport !== "http" && transport !== "relay") throw new UsageError("Unknown Claude transport")
  // LLD 13 §7.2: Codex compacts after a turn that ends above this share of the window (default 50); "off" leaves Codex alone.
  const compactFlag = values.get("--codex-compact")
  const codexCompact = compactFlag === undefined ? state?.codexCompact ?? 50 : compactFlag === "off" ? 0 : Number(compactFlag)
  if (!Number.isInteger(codexCompact) || codexCompact < 0 || codexCompact > 95 || (codexCompact > 0 && codexCompact < 20)) throw new UsageError("--codex-compact takes a whole percentage from 20 to 95, or off")
  // LLD 14 §4.5: "standing" (default for a local MainSpace) lets Agents use MASP with no host prompt; "ask" leaves hosts as they are.
  const permissionsFlag = values.get("--permissions")
  if (permissionsFlag !== undefined && permissionsFlag !== "standing" && permissionsFlag !== "ask") throw new UsageError("--permissions takes standing or ask")
  const options: Options = { data, server: origin.origin, catalog, command: "setup", codexCompact, ...(permissionsFlag ? { permissions: permissionsFlag } : {}), plan: switches.has("--plan"), service: !switches.has("--no-service"), watch: !switches.has("--no-watch") && (switches.has("--watch") || (state?.watch ?? true)), transport, resume: switches.has("--resume"), ...(platform ? { platform } : {}) }
  if (command === "notify") {
    const toggle = positional[1]
    if (toggle === "on" || toggle === "off") { setNotify(data, toggle === "on"); console.log(`MASP invitation notices ${toggle}`); return 0 }
    if (toggle !== undefined) throw new UsageError("notify takes on or off")
    // A one-shot check keeps running until its notice windows are closed, or they would close with it (see notify/desktop.ts).
    console.log(JSON.stringify({ enabled: notifyEnabled(data), shown: await checkInvitations(data, options.server, notice => showNotice(notice, process.env, { wait: true })) + await checkUsageWarnings(data, options.server, notice => showNotice(notice, process.env, { wait: true })) + await checkHeldMessages(data, options.server, notice => showNotice(notice, process.env, { wait: true })) }))
    return 0
  }
  if (command === "folders") {
    // LLD 17 §4.4: the folder watch's rounds for a while (three seconds unless `--for <seconds>` says more), as the
    // watcher runs them all the time. Prints how many times it catalogued an open session's folders.
    const until = Date.now() + 1000 * Math.min(600, Math.max(1, Number(values.get("--for") ?? 3) || 3))
    const watch = newFolderWatch()
    let sent = 0
    while (Date.now() < until) { sent += await folderRound(data, options.server, watch); await new Promise(resolve => setTimeout(resolve, 500)) }
    console.log(JSON.stringify({ sent }))
    return 0
  }
  if (command === "port") {
    // LLD 16 §7.2: rounds until one starts nothing, each to its end (a Port session may leave a wake for the next round).
    // `--wait <seconds>` lets MainSpace hold the first question open until a job comes.
    let started = await portRound(data, options.server, process.env, undefined, Math.min(25, Math.max(0, Number(values.get("--wait") ?? 0) || 0)))
    await portIdle()
    for (let more = started, rounds = 0; more > 0 && rounds < 5; rounds++) { more = await portRound(data, options.server, process.env); await portIdle(); started += more }
    console.log(JSON.stringify({ started }))
    return 0
  }
  if (command === "doctor") { const report = await doctor(data, catalog); console.log(JSON.stringify(report, null, 2)); return report.ok ? 0 : 3 }
  // LLD 16 §19.7 (D7): one question for every MASP command a host wants approved. `--yes` is the user's answer, passed on by
  // whoever asked them (an agent asks its user first); with no answer and a terminal the question is put here; with neither,
  // the group is shown and nothing is recorded.
  if (command === "approve-hooks") {
    const waiting = await hostApprovals(data, false)
    if (!waiting || waiting.awaiting.length === 0) { console.log("No MASP hook is waiting for approval."); return 0 }
    console.log(`Codex will not run these ${waiting.awaiting.length} MASP hooks until you approve them. They are MASP's own; nothing else is touched.`)
    for (const hook of waiting.awaiting) console.log(`  ${hook.event} (${hook.status}): ${hook.command}`)
    let yes = switches.has("--yes")
    if (!yes && process.stdin.isTTY && process.stdout.isTTY) {
      const { createInterface } = await import("node:readline/promises")
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try { yes = /^y(es)?$/i.test((await rl.question("Approve them all? [y/N] ")).trim()) } finally { rl.close() }
    }
    if (!yes) { console.log("Nothing was recorded. To approve: masp-adapter approve-hooks --yes (an agent asks its user first)."); return 3 }
    const done = await hostApprovals(data, true)
    console.log(`Approved ${done?.approved.length ?? 0} of ${waiting.awaiting.length}.${done?.backup ? " Codex's config was backed up to " + done.backup + "." : ""}`)
    if (done?.still.length) { console.log(`Codex still reports ${done.still.length} as not trusted: approve them in Codex itself (its hooks review).`); return 3 }
    console.log("Restart Codex so its running app loads the approval.")
    return 0
  }
  if (command === "dashboard") return openDashboard(data, options.server, { open: !switches.has("--no-open") })
  if (command === "enable" || command === "disable") {
    const target = parsePlatform(positional[1])
    if (options.plan) throw new Error("Use setup --plan to inspect configuration")
    await setEnabled(data, catalog, target, command === "enable")
    if (command === "disable") return 0
    const result = await install({ ...options, platform: target })
    printInstall(result, switches.has("--json")); return result.code
  }
  if (command === "watch") {
    if (!state) throw new Error("Run setup before watch")
    const path = join(data, "install", "watch.lock")
    mkdirSync(join(data, "install"), { recursive: true })
    if (existsSync(path)) {
      const pid = Number(readFileSync(path, "utf8"))
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid watcher lock")
      try { process.kill(pid, 0); return 0 } catch { rmSync(path) }
    }
    writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 })
    const stop = new AbortController()
    process.once("SIGINT", () => stop.abort())
    process.once("SIGTERM", () => stop.abort())
    // LLD 10 §10: invitation notices run beside reconciliation, every few seconds, one check at a time.
    let checking = false
    const notices = setInterval(() => {
      const current = readState(data)
      if (checking || !current) return
      checking = true
      // LLD 11 §8 and LLD 12 §9.6: usage warnings and held-message notices travel the same path, in the same round.
      void checkTypedCodes(data, current.server).catch(() => 0).then(() => checkInvitations(data, current.server)).catch(() => 0).then(() => checkUsageWarnings(data, current.server)).catch(() => 0).then(() => checkHeldMessages(data, current.server)).catch(() => 0).then(() => checkShareNotices(data, current.server)).catch(() => 0).finally(() => { checking = false })
    }, 5_000)
    // LLD 16 §7.2: the Port. Every two seconds MainSpace is asked for the Port jobs and wakes of this machine's hosts; each is
    // started at once and runs beside the others. Asking is also what tells MainSpace a Port can be started here.
    let asking = false
    const ports = setInterval(() => {
      const current = readState(data)
      if (asking || !current) return
      asking = true
      void portRound(data, current.server).catch(() => 0).finally(() => { asking = false })
    }, 2_000)
    // LLD 17 §4.4: the folder watch. Twice a second the rule and skill folders of every open session are looked at
    // without reading a file, and catalogued once they have been quiet for two seconds, so a file changed outside a tool
    // call (an editor, a pull) is in the keys within five seconds.
    const folderWatch = newFolderWatch()
    let looking = false
    const folders = setInterval(() => {
      const current = readState(data)
      if (looking || !current) return
      looking = true
      void folderRound(data, current.server, folderWatch).catch(() => 0).finally(() => { looking = false })
    }, 500)
    // LLD 11 §6.2: token usage written during long turns, read every 30 seconds, one pass at a time.
    let sweeping = false
    const sweeps = setInterval(() => {
      const current = readState(data)
      if (sweeping || !current) return
      sweeping = true
      void sweepUsage(data, current.server).catch(() => undefined).finally(() => { sweeping = false })
    }, 30_000)
    try {
      while (!stop.signal.aborted) {
        const current = readState(data)
        if (!current?.watch || !current.managedAll || current.version !== catalog.version) break
        try { await install({ ...options, server: current.server, transport: current.transport, codexCompact: current.codexCompact ?? 50, command: "reconcile", service: false, watch: true, resume: false }) }
        catch { console.error("[masp] reconcile deferred; inspect doctor and install/operation.json") }
        await new Promise<void>(resolve => {
          const done = () => { clearTimeout(timer); stop.signal.removeEventListener("abort", done); resolve() }
          const timer = setTimeout(done, 60_000)
          stop.signal.addEventListener("abort", done, { once: true })
          if (stop.signal.aborted) done()
        })
      }
    } finally {
      clearInterval(notices)
      clearInterval(ports)
      clearInterval(folders)
      clearInterval(sweeps)
      rmSync(path, { force: true })
      const next = readState(data)
      // The watcher relaunches on the Node that runs it; an executable path in the state is never launched.
      if (!stop.signal.aborted && next?.watch && next.managedAll && next.version !== catalog.version) launch(process.execPath, [join(data, "runtime", "adapter-launcher.cjs"), "watch"])
    }
    return 0
  }
  if (command !== "setup" && command !== "upgrade" && command !== "reconcile") { console.error(usage); return 2 }
  const result = await install({ ...options, command })
  printInstall(result, switches.has("--json"))
  // A person at a terminal lands on their dashboard, signed in; scripts, CI and --json/--plan runs never open a browser.
  if (result.code === 0 && !options.plan && command !== "reconcile" && result.state?.local && process.stdout.isTTY && !process.env.CI && !switches.has("--json") && !switches.has("--no-open"))
    await openDashboard(data, result.state.server, { open: true })
  return result.code
}

main(process.argv.slice(2)).then(code => { process.exitCode = code }).catch(error => {
  console.error(`[masp] ${error instanceof Error ? error.message : "Installer failed"}`)
  process.exitCode = error instanceof UsageError ? 2 : 1
})
