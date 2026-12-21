import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Catalog, Platform } from "../catalog.js"
import { detectOpenCode, openCodeConfig } from "../hosts/opencode.js"
import { claudeMcp, claudeSettings, detectClaude } from "../hosts/claude.js"
import { codexConfig, codexHooks, detectCodex, prepareCodex } from "../hosts/codex.js"
import { patchHostConfig, type HostConfigOptions } from "../hosts/config.js"
import { atomicWrite, fileHash, lock, readState, readText, saveState, type HostRecord, type InstallState } from "./state.js"
import { isDowngrade, planHost } from "./policy.js"
import { adapterRoot, installLauncher, pruneReleases, serverCli, stageRuntime, verifyRuntime } from "./runtime.js"
import { backupConfig, backupState, health, identifyServer, installWatcher, startServer, stopServer, waitHealthy } from "./service.js"
import { launch, run } from "./process.js"
import { pathToFileURL } from "node:url"
import { hostSupport, DATA_FILES, isLoopbackUrl } from "@masp/shared"
import { usageHealth } from "./usage-health.js"
import { ClaudeMeta, CodexEnrollment, codexStoreFile, type PermissionsMode } from "@masp/adapter-core"

export interface Options {
  data: string; server: string; catalog: Catalog; command: "setup" | "upgrade" | "reconcile"
  platform?: Platform; plan: boolean; service: boolean; watch: boolean; transport: "http" | "relay"; resume: boolean
  // LLD 13 §7.2 Codex step 1: the share of the window above which Codex compacts after a turn has ended; 0 leaves Codex as it is.
  codexCompact: number
  // LLD 14 §4.5: standing permission or ask; absent keeps the installation's choice, else the default for its location.
  permissions?: PermissionsMode | undefined
}
interface Change { file: string; before: string | undefined; after: string }
interface Journal { version: string; server: string; phase: string; startedAt: number; backup?: string; previousCli?: string; error?: string }

const localOrigin = (server: string): boolean => isLoopbackUrl(server)
const filesFor = (platform: string) => platform === "opencode" ? [openCodeConfig()] : platform === "codex" ? [codexConfig(), codexHooks()] : [claudeSettings(), claudeMcp()]
const hostFiles = () => [openCodeConfig(), claudeSettings(), claudeMcp(), codexConfig(), codexHooks()]
const kindFor = (platform: string, file: string) => platform === "codex" && file === codexHooks() ? "hooks" : platform === "claude-code" && file === claudeMcp() ? "mcp" : "settings"

// Drift is a MASP-owned entry that differs from what the installer would write, or a file it can no longer patch.
// Hosts rewrite their own files (Claude Code rewrites `.claude.json` on nearly every turn), so the whole-file
// digest in the state record is evidence only, never the conflict signal.
function ownedDrift(platform: Platform, files: string[], config: HostConfigOptions): boolean {
  if (platform === "codex") try { config.codex ??= prepareCodex(config.data, config.server) } catch { return false }
  return files.some(file => {
    const text = readText(file)
    try { return patchHostConfig(platform, text, config, kindFor(platform, file)) !== text } catch { return true }
  })
}

async function plans(options: Options, state: InstallState | undefined, runtime: string, remove = false): Promise<{ hosts: Record<string, HostRecord>; changes: Change[] }> {
  const detected = { opencode: await detectOpenCode(), "claude-code": await detectClaude(), codex: await detectCodex() }
  const hosts: Record<string, HostRecord> = { ...state?.hosts }
  const changes: Change[] = []
  const targets = options.platform ? [options.platform] : ["opencode", "claude-code", "codex"] as const
  const config: HostConfigOptions = {
    data: options.data, server: options.server, plugin: join(adapterRoot(runtime), "dist", "adapters", "opencode"),
    launcher: join(options.data, "runtime", "adapter-launcher.cjs"), node: process.execPath, transport: options.transport, remove, codexCompact: options.codexCompact, ...(state?.codexCompact !== undefined ? { codexCompactPrevious: state.codexCompact } : {}),
    permissions: options.permissions ?? state?.permissions ?? (localOrigin(options.server) ? "standing" : "ask"), codexApprovalPrevious: state?.permissions === "standing",   // set only by a release that writes the key
    ...(state ? { previousPlugin: join(adapterRoot(state.runtime), "dist", "adapters", "opencode") } : {}),
  }
  for (const platform of targets) {
    const files = filesFor(platform)
    const previous = state?.hosts[platform]
    const excluded = state?.excluded.includes(platform) ?? false
    const configured = Boolean(previous && Object.keys(previous.files).length)
    const drift = options.command === "reconcile" && configured && detected[platform].detected && !excluded && ownedDrift(platform, files, config)
    const status = planHost(detected[platform], platform, excluded, drift)
    hosts[platform] = { status, files: previous?.files ?? {}, ...(detected[platform].version ? { version: detected[platform].version } : {}) }
    if (!remove && status !== "ready_to_configure" && status !== "configured_pending_activation") continue
    if (platform === "codex") {
      config.codex ??= prepareCodex(options.data, options.server)
      const file = codexStoreFile(options.data, config.codex.id)
      const before = readText(file), after = JSON.stringify(CodexEnrollment.parse(config.codex), null, 2) + "\n"
      if (!remove && before !== after) changes.push({ file, before, after })
    }
    for (const file of files) {
      const before = readText(file)
      if (remove && before === undefined) continue
      const after = patchHostConfig(platform, before, config, kindFor(platform, file))
      if (before !== after) changes.push({ file, before, after })
    }
  }
  return { hosts, changes }
}

function applyChanges(changes: Change[]): void {
  for (const change of changes) if (readText(change.file) !== change.before) throw new Error(`Configuration changed during setup: ${change.file}`)
  for (const change of changes) {
    if (readText(change.file) !== change.before) throw new Error(`Configuration conflict: ${change.file}`)
    atomicWrite(change.file, change.after)
  }
}

function credentials(data: string, server: string, platform: string, local: boolean): void {
  const file = join(data, platform, DATA_FILES.auth)
  if (local) {
    const token = readFileSync(join(data, `adapter-${platform}.key`), "utf8").trim()
    atomicWrite(file, JSON.stringify({ server, token }))
  } else {
    const auth = JSON.parse(readFileSync(file, "utf8")) as { server?: string; token?: string }
    if (auth.server !== server || !auth.token) throw new Error(`Provision origin-bound ${platform} credentials before remote setup`)
  }
}

export async function install(options: Options): Promise<{ code: number; state?: InstallState; plan?: unknown }> {
  const { data, catalog } = options
  const local = localOrigin(options.server)
  if (local && options.service && new URL(options.server).protocol !== "http:") throw new Error("Managed native MainSpace uses HTTP; use --no-service to attach to an existing HTTPS endpoint")
  const old = readState(data)
  const permissions: PermissionsMode = options.permissions ?? old?.permissions ?? (local ? "standing" : "ask")
  const expectedRuntime = join(data, "runtime", "releases", `${catalog.version}${local ? "" : "-client"}`)
  if (options.command === "reconcile" && (!old || old.version !== catalog.version)) throw new Error("Reconciliation requires the installed paired adapter release")
  const initialPlan = await plans(options, old, expectedRuntime)
  const current = await health(options.server)
  if ((current && isDowngrade(current.version, catalog.serverVersion)) || (old && isDowngrade(old.version, catalog.version))) throw new Error("Downgrades require explicit backup restoration; no runtime replaced")
  if (options.plan) return { code: 0, plan: { version: catalog.version, local, server: options.server, currentServer: current?.version ?? null, hosts: initialPlan.hosts, files: initialPlan.changes.map(c => c.file), runtime: expectedRuntime, codexCompact: options.codexCompact, permissions } }
  if (options.command === "reconcile" && !current) return { code: 3, plan: { status: "mainspace_unavailable", retry: "next_reconciliation" } }
  if (options.command === "upgrade" && options.platform) throw new Error("Paired upgrades apply to all managed hosts; omit --platform")
  const release = lock(data)
  const journalFile = join(data, "install", "operation.json")
  let ownedJournal = false
  let journal: Journal = { version: catalog.version, server: options.server, phase: "planned", startedAt: Date.now() }
  const checkpoint = (phase: string) => { journal.phase = phase; atomicWrite(journalFile, JSON.stringify(journal, null, 2)) }
  try {
    if (JSON.stringify(readState(data)) !== JSON.stringify(old)) throw new Error("Installer state changed while planning; retry")
    const priorText = readText(journalFile)
    if (priorText) {
      const prior = JSON.parse(priorText) as Journal
      if (prior.phase !== "committed") {
        if (!options.resume) throw new Error("An interrupted operation exists; inspect operation.json, then use --resume")
        if (prior.version !== catalog.version || prior.server !== options.server) throw new Error("Resume must use the same release and server")
        journal = prior
      }
    }
    ownedJournal = true
    if (current && current.version !== catalog.serverVersion && options.command !== "upgrade") throw new Error("A different MainSpace release is running; use the explicit upgrade command")
    if (!local && (!current || current.version !== catalog.serverVersion)) throw new Error("Remote MainSpace must be reachable and match this release")
    if (options.command === "reconcile") verifyRuntime(expectedRuntime, catalog, local)
    else stageRuntime(data, catalog, local)
    checkpoint("staged")
    const cli = serverCli(expectedRuntime)
    const needsServer = local && (!current || current.version !== catalog.serverVersion)
    if (needsServer && !options.service) throw new Error("Matching MainSpace must already be running with --no-service")
    if (!journal.backup && (initialPlan.changes.length || needsServer || options.command === "upgrade")) {
      if (local && current && options.command === "upgrade") {
        journal.previousCli = identifyServer(data, options.server).cli
        checkpoint("stopping")
        await stopServer(data, options.server)
      } else if (local && !current && existsSync(join(data, DATA_FILES.pid))) {
        const pid = Number(readFileSync(join(data, DATA_FILES.pid), "utf8"))
        let alive = false
        try { process.kill(pid, 0); alive = true } catch { /* Stale pid file. */ }
        if (alive) throw new Error("An unhealthy MainSpace process is still alive; stop it before backup")
      }
      if (local && (options.command === "upgrade" || needsServer)) {
        journal.backup = backupState(data, hostFiles(), cli, journal.previousCli ?? (old?.local ? serverCli(old.runtime) : undefined))
      } else {
        // Configuration-only repairs never pretend that a live SQLite file copy is a consistent backup.
        journal.backup = backupConfig(data, initialPlan.changes)
      }
      checkpoint("backed_up")
    }
    if (local && (needsServer || options.command === "upgrade")) {
      const now = await health(options.server)
      if (!now) startServer(data, cli, Number(new URL(options.server).port || (new URL(options.server).protocol === "https:" ? 443 : 80)))
      await waitHealthy(options.server, catalog.serverVersion)
      if (journal.backup && existsSync(join(journal.backup, "data", DATA_FILES.db))) {
        run(process.execPath, [cli, "verify-state", join(data, DATA_FILES.db), "--baseline", join(journal.backup, "data", DATA_FILES.db)], process.env, 120_000)
      }
    }
    checkpoint("server_ready")
    const launcher = installLauncher(data)
    const next: InstallState = { version: catalog.version, server: options.server, runtime: expectedRuntime, node: process.execPath, local, managedAll: Boolean(old?.managedAll || !options.platform), watch: options.watch, transport: options.transport, codexCompact: options.codexCompact, permissions, excluded: old?.excluded ?? [], hosts: initialPlan.hosts, updatedAt: Date.now() }
    for (const [platform, result] of Object.entries(next.hosts)) {
      if (!['ready_to_configure', 'configured_pending_activation'].includes(result.status)) continue
      credentials(data, options.server, platform, local)
      if (platform === "claude-code") {
        const file = join(data, platform, "meta.json")
        const previous = ClaudeMeta.safeParse(JSON.parse(readText(file) ?? "{}"))
        const meta: ClaudeMeta = { ...(previous.success ? previous.data : {}), server: options.server, hostVersion: result.version ?? "unknown", hookPath: join(adapterRoot(expectedRuntime), "dist", "adapters", platform, "hook.js"), permissions }
        atomicWrite(file, JSON.stringify(ClaudeMeta.parse(meta), null, 2))
      }
    }
    // A changed --permissions reaches an already configured Claude Code host too: the hook reads it from meta.json.
    const claudeMetaFile = join(data, "claude-code", "meta.json"), claudeMeta = ClaudeMeta.safeParse(JSON.parse(readText(claudeMetaFile) ?? "null"))
    if (claudeMeta.success && claudeMeta.data.permissions !== permissions) atomicWrite(claudeMetaFile, JSON.stringify(ClaudeMeta.parse({ ...claudeMeta.data, permissions }), null, 2))
    applyChanges(initialPlan.changes)
    checkpoint("hosts_configured")
    for (const [platform, result] of Object.entries(next.hosts)) {
      if (!['ready_to_configure', 'configured_pending_activation'].includes(result.status)) continue
      result.files = Object.fromEntries(filesFor(platform).map(file => [file, fileHash(file)]))
      result.status = "configured_pending_activation"
    }
    // A MainSpace just started may be busy for a moment (moving its keys into the system key store on the first start of
    // 0.12.5), so the final check waits as the first one does rather than judging one two-second answer.
    for (const deadline = Date.now() + 30_000; !(await health(options.server));) {
      if (Date.now() > deadline) throw new Error("MainSpace unavailable during final verification")
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    saveState(data, next)
    checkpoint("verified")
    if (options.watch && next.managedAll && options.command !== "reconcile") installWatcher(data, launcher)
    checkpoint("committed")
    pruneReleases(data, [next.runtime, ...(old?.runtime ? [old.runtime] : [])])
    if (next.hosts["claude-code"]?.status === "configured_pending_activation" && (options.command !== "reconcile" || !old?.hosts["claude-code"])) {
      launch(process.execPath, [launcher, "hook", "--backfill"], { ...process.env, MASP_DATA_DIR: data, MASP_SERVER: options.server })
    }
    if (next.hosts.codex?.status === "configured_pending_activation" && (options.command !== "reconcile" || !old?.hosts.codex)) {
      const store = prepareCodex(data, options.server)
      run(process.execPath, [launcher, "codex-hook", store.id, "--backfill"], { ...process.env, MASP_DATA_DIR: data, MASP_SERVER: options.server, CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }, 120_000)
    }
    return { code: !Object.values(next.hosts).some(h => h.status === "configured_pending_activation") || Object.values(next.hosts).some(h => ["incompatible", "version_unknown", "config_conflict"].includes(h.status)) ? 3 : 0, state: next }
  } catch (error) {
    // Keep the last reached phase; do not roll an older binary onto a migrated database.
    journal.error = error instanceof Error ? error.message : "Installation failed"
    if (ownedJournal) atomicWrite(journalFile, JSON.stringify(journal, null, 2))
    throw error
  } finally { release() }
}

export async function setEnabled(data: string, catalog: Catalog, platform: Platform, enabled: boolean): Promise<void> {
  const release = lock(data)
  try {
    const state = readState(data)
    if (!state) throw new Error("Run setup first")
    if (state.version !== catalog.version) throw new Error("Use the installed adapter version to change host policy")
    const options: Options = { data, server: state.server, catalog, command: "setup", platform, plan: false, service: false, watch: state.watch, transport: state.transport, codexCompact: state.codexCompact ?? 50, resume: false }
    if (!enabled) {
      const planned = await plans(options, state, state.runtime, true)
      backupConfig(data, planned.changes)
      applyChanges(planned.changes)
    }
    state.excluded = enabled ? state.excluded.filter(p => p !== platform) : [...new Set([...state.excluded, platform])]
    if (enabled) delete state.hosts[platform]
    else state.hosts[platform] = { status: "disabled", files: {} }
    saveState(data, state)
  } finally { release() }
}

// LLD 16 §19.7 (D7): the hooks a host will not run until its user approves them, as one group, and the approval. Today the
// host that asks is Codex. `approve` is the user's yes: this is never called with it for an install nobody answers.
export interface AwaitingHook { event: string; command: string; key: string; hash: string; status: string }
export async function hostApprovals(data: string, approve: boolean): Promise<{ host: "codex"; awaiting: AwaitingHook[]; approved: AwaitingHook[]; still: AwaitingHook[]; backup?: string } | undefined> {
  const state = readState(data)
  if (!state || state.hosts.codex?.status !== "configured_pending_activation" && state.hosts.codex?.status !== "ready_to_configure") return undefined
  const module = await import(pathToFileURL(join(adapterRoot(state.runtime), "dist/adapters/codex/binding.js")).href) as {
    hooksAwaiting: (store: unknown) => Promise<AwaitingHook[]>
    approveHooks: (store: unknown) => Promise<{ approved: AwaitingHook[]; still: AwaitingHook[]; backup?: string }>
  }
  const store = prepareCodex(data, state.server)
  const awaiting = await module.hooksAwaiting(store)
  if (!approve || awaiting.length === 0) return { host: "codex", awaiting, approved: [], still: awaiting }
  return { host: "codex", awaiting, ...(await module.approveHooks(store)) }
}
export async function doctor(data: string, catalog: Catalog): Promise<Record<string, unknown> & { ok: boolean }> {
  const state = readState(data)
  if (!state) return { ok: false, status: "not_installed", version: catalog.version }
  let runtime = "verified"
  try { verifyRuntime(state.runtime, catalog, state.local) } catch { runtime = "invalid" }
  const result = await plans({ data, server: state.server, catalog, command: "reconcile", plan: true, service: false, watch: state.watch, transport: state.transport, codexCompact: state.codexCompact ?? 50, resume: false }, state, state.runtime)
  const server = await health(state.server)
  const auth = Object.fromEntries(Object.entries(state.hosts).filter(([, h]) => h.status === "configured_pending_activation").map(([platform]) => {
    try {
      const value = JSON.parse(readFileSync(join(data, platform, DATA_FILES.auth), "utf8")) as { server?: string; token?: string }
      return [platform, value.server === state.server && Boolean(value.token)]
    } catch { return [platform, false] }
  }))
  const ok = runtime === "verified" && state.version === catalog.version && server?.version === catalog.serverVersion && Object.values(auth).every(Boolean) && !Object.values(result.hosts).some(h => ["config_conflict", "version_unknown", "incompatible"].includes(h.status))
  const relayDir = join(data, "install", "relays")
  const relays: unknown[] = []
  if (existsSync(relayDir)) for (const file of readdirSync(relayDir).filter(f => /^\d+\.json$/.test(f))) {
    try {
      const report = JSON.parse(readFileSync(join(relayDir, file), "utf8")) as { pid: number; state: string; version: string; server: string; updatedAt: number; attempt: number }
      if (!Number.isSafeInteger(report.pid) || report.pid <= 0) continue
      process.kill(report.pid, 0)
      if (report.state !== "closed") relays.push({ pid: report.pid, state: report.state, version: report.version, server: report.server, updatedAt: report.updatedAt, attempt: report.attempt })
    } catch { /* Stale/invalid process diagnostics are not live transport evidence. */ }
  }
  let codex: Record<string, unknown> | undefined
  if (runtime === "verified" && state.hosts.codex?.status === "configured_pending_activation") {
    try {
      const module = await import(pathToFileURL(join(adapterRoot(state.runtime), "dist/adapters/codex/binding.js")).href) as { inspectStore: (store: unknown) => Promise<Record<string, unknown>> }
      codex = await module.inspectStore(prepareCodex(data, state.server))
    } catch { codex = { lifecycle: "store_enrollment_required" } }
  }
  // A configured host on a version newer than every verified one works, but the operator should see that it is unverified.
  const hosts = Object.fromEntries(Object.entries(result.hosts).map(([platform, host]) => [platform,
    host.status === "configured_pending_activation" && hostSupport(platform as Platform, host.version) === "untested" ? { ...host, support: "untested" } : host]))
  // LLD 11: whether each host's Agents are reporting token usage, and records a host replaced. Report only; `ok` is unchanged.
  const usage = server ? await usageHealth(data, state.server).catch(() => ({})) : {}
  return { ok, version: state.version, server: server ?? "unavailable", runtime, credentials: auth, hosts, transport: state.transport, permissions: state.permissions ?? (state.local ? "standing" : "ask"), relays, codex, usage, nativeAcceptance: "requires_human_verification" }
}
