import { homedir } from "node:os"
import { join } from "node:path"
import { ROOM_UNATTENDED_TOKENS, type IdleSettings } from "@masp/shared"

export type LogLevel = "debug" | "info" | "warn" | "error"

export interface Config {
  host: string
  port: number
  dataDir: string
  allowRemote: boolean
  logLevel: LogLevel
  // An Agent is online if it did anything within this many minutes.
  activeWindowMin: number
  // Box 2: cap on the active table; whether /mcp is served.
  rosterMax: number
  mcp: boolean
  // Box 6 Part 1: cap on GET /v1/dispatches?wait=
  dispatchWaitMaxS: number
  subspaceMaxMembers: number
  messageMax: number
  // LLD 09: the recovery digest injected after compaction.
  selfDigestMax: number
  selfDigestNotes: number
  // LLD 11: the warnings about one Agent's token consumption.
  usage: UsageLimits
  // LLD 12: token optimization.
  opt: OptLimits
  // LLD 14 §13.4: the tokens an Agent may consume in 24 hours in turns MASP started for continuous rooms' messages.
  roomUnattendedTokens: number
  // LLD 15: how long MainSpace must have known a host's entry before an Agent can share it (§8.1), and how long a
  // connector has to come up and connect (§6.12).
  connectors: { minAgeS: number; startTimeoutS: number; idleS: number; callTimeoutS: number; resultMax: number; shareNotice: boolean; autoShare: boolean }
  // LLD 16: the MASP Port. `MASP_PORTS=off` turns it off; MASP_PORT itself is the TCP port.
  ports: { enabled: boolean; wakesPerHour: number; resume: boolean; concurrency: number; budgetPct: number | null }
}

export interface UsageLimits {
  warnings: boolean
  accelFactor: number
  accelFloorUncached: number
  accelFloorOutput: number
  growthTokens: number
}

export const DEFAULT_USAGE_LIMITS: UsageLimits = { warnings: true, accelFactor: 3, accelFloorUncached: 200_000, accelFloorOutput: 50_000, growthTokens: 60_000 }

// LLD 12: token optimization. Every value is a setting (DEPLOY.md); these are the starting values of §6, §8, §9 and §14.
export interface OptLimits {
  notices: boolean                     // MASP_OPT_NOTICES=off: no optimization notice to an Agent; the warnings continue
  rollout: "half" | "all" | "off"      // MASP_OPT_ROLLOUT: which threads get the working rules and notices (§14)
  contextStep: number
  stepFloor: number
  stepRatio: number
  fanoutCount: number
  fanoutFloor: number
  switchFloor: number
  coldFloor: number
  expiryLeadS: number
  expiryMinTtlS: number
  partialFloor: number
  partialShare: number
  outputFloor: number
  outputFactor: number
  compactFloorShare: number
  windowDefault: number
  weights: { read: number; write: number; write1h: number; output: number } | null
  regrowthFactor: number
  regrowthStep: number
  pauseS: number
  cacheTtlDefaultS: number
  coldWakeMaxContext: number
  heldNoticeS: number
  waitBudgetS: number
  waitBudgetReads: number
  sweepMs: number                      // how often the timer rules run (cache_expiring, a held large_context notice)
  repeatS: number                      // a rule fires, and a notice goes to an Agent, at most once in this time
  idle: IdleSettings                   // LLD 13 §5: the warm window, the close-out and the added-token budget
}

export const DEFAULT_OPT_LIMITS: OptLimits = {
  notices: true, rollout: "half",
  contextStep: 100_000, stepFloor: 100_000, stepRatio: 100, fanoutCount: 4, fanoutFloor: 10_000_000,
  switchFloor: 50_000, coldFloor: 50_000, expiryLeadS: 300, expiryMinTtlS: 1800, partialFloor: 2000, partialShare: 0.1,
  outputFloor: 3000, outputFactor: 2, compactFloorShare: 0.5, windowDefault: 200_000,
  weights: { read: 0.1, write: 1.25, write1h: 2, output: 5 }, regrowthFactor: 2, regrowthStep: 20_000, pauseS: 60,
  cacheTtlDefaultS: 300, coldWakeMaxContext: 50_000, heldNoticeS: 120, waitBudgetS: 1800, waitBudgetReads: 20, sweepMs: 30_000, repeatS: 1800,
  idle: { window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, checkpoint: true, budget_pct: 1 },
}

export function optLimitsFromEnv(env: NodeJS.ProcessEnv): OptLimits {
  const D = DEFAULT_OPT_LIMITS
  const num = (name: string, fallback: number, ok: (v: number) => boolean = (v) => v > 0): number => {
    const value = Number(env[name] ?? fallback)
    if (!Number.isFinite(value) || !ok(value)) throw new Error(`${name} is out of range`)
    return value
  }
  const rollout = (env.MASP_OPT_ROLLOUT ?? D.rollout) as OptLimits["rollout"]
  if (!["half", "all", "off"].includes(rollout)) throw new Error("MASP_OPT_ROLLOUT must be half, all or off")
  return {
    notices: env.MASP_OPT_NOTICES !== "off", rollout,
    contextStep: num("MASP_OPT_CONTEXT_STEP", D.contextStep), stepFloor: num("MASP_OPT_STEP_FLOOR", D.stepFloor), stepRatio: num("MASP_OPT_STEP_RATIO", D.stepRatio),
    fanoutCount: num("MASP_OPT_FANOUT_COUNT", D.fanoutCount), fanoutFloor: num("MASP_OPT_FANOUT_FLOOR", D.fanoutFloor),
    switchFloor: num("MASP_OPT_SWITCH_FLOOR", D.switchFloor), coldFloor: num("MASP_OPT_COLD_FLOOR", D.coldFloor),
    expiryLeadS: num("MASP_OPT_EXPIRY_LEAD_S", D.expiryLeadS), expiryMinTtlS: num("MASP_OPT_EXPIRY_MIN_TTL_S", D.expiryMinTtlS),
    partialFloor: num("MASP_OPT_PARTIAL_FLOOR", D.partialFloor), partialShare: num("MASP_OPT_PARTIAL_SHARE", D.partialShare, (v) => v > 0 && v < 1),
    outputFloor: num("MASP_OPT_OUTPUT_FLOOR", D.outputFloor), outputFactor: num("MASP_OPT_OUTPUT_FACTOR", D.outputFactor),
    compactFloorShare: num("MASP_OPT_COMPACT_FLOOR_SHARE", D.compactFloorShare, (v) => v > 0 && v <= 1), windowDefault: num("MASP_OPT_WINDOW_DEFAULT", D.windowDefault),
    weights: env.MASP_OPT_WEIGHTS === "off" ? null : { read: num("MASP_OPT_WEIGHT_READ", D.weights!.read), write: num("MASP_OPT_WEIGHT_WRITE", D.weights!.write), write1h: num("MASP_OPT_WEIGHT_WRITE_1H", D.weights!.write1h), output: num("MASP_OPT_WEIGHT_OUTPUT", D.weights!.output) },
    regrowthFactor: num("MASP_OPT_REGROWTH_FACTOR", D.regrowthFactor), regrowthStep: num("MASP_OPT_REGROWTH_STEP", D.regrowthStep), pauseS: num("MASP_OPT_PAUSE_S", D.pauseS),
    cacheTtlDefaultS: num("MASP_CACHE_TTL_DEFAULT_S", D.cacheTtlDefaultS), coldWakeMaxContext: num("MASP_COLD_WAKE_MAX_CONTEXT", D.coldWakeMaxContext),
    heldNoticeS: num("MASP_HELD_NOTICE_S", D.heldNoticeS), waitBudgetS: num("MASP_WAIT_BUDGET_S", D.waitBudgetS), waitBudgetReads: num("MASP_WAIT_BUDGET_READS", D.waitBudgetReads),
    sweepMs: num("MASP_OPT_SWEEP_MS", D.sweepMs, (v) => v >= 100),
    repeatS: num("MASP_OPT_REPEAT_S", D.repeatS),
    idle: {
      window_s: num("MASP_WARM_WINDOW_S", D.idle.window_s, Number.isInteger), margin_s: num("MASP_KEEPALIVE_MARGIN_S", D.idle.margin_s, Number.isInteger),
      min_context: num("MASP_IDLE_MIN_CONTEXT", D.idle.min_context, (v) => Number.isInteger(v) && v >= 0),
      keepalive: env.MASP_KEEPALIVE !== "off", closeout: env.MASP_CLOSEOUT !== "off", checkpoint: env.MASP_CHECKPOINT !== "off",
      budget_pct: num("MASP_ADDED_BUDGET_PCT", D.idle.budget_pct, (v) => v >= 0 && v <= 100),
    },
  }
}

const LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"]

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.MASP_PORT ?? 8787)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`MASP_PORT must be an integer in 1..65535, got ${env.MASP_PORT}`)
  }
  const level = (env.MASP_LOG_LEVEL ?? "info") as LogLevel
  if (!LEVELS.includes(level)) {
    throw new Error(`MASP_LOG_LEVEL must be one of ${LEVELS.join(", ")}, got ${env.MASP_LOG_LEVEL}`)
  }
  const activeWindowMin = Number(env.MASP_ACTIVE_WINDOW_MIN ?? 10)
  if (!Number.isFinite(activeWindowMin) || activeWindowMin <= 0) {
    throw new Error(`MASP_ACTIVE_WINDOW_MIN must be a positive number of minutes, got ${env.MASP_ACTIVE_WINDOW_MIN}`)
  }
  const subspaceMaxMembers = Number(env.MASP_SUBSPACE_MAX_MEMBERS ?? 16)
  if (!Number.isInteger(subspaceMaxMembers) || subspaceMaxMembers < 1 || subspaceMaxMembers > 16) throw new Error("MASP_SUBSPACE_MAX_MEMBERS must be an integer in 1..16")
  const messageMax = Number(env.MASP_MESSAGE_MAX ?? 16000)
  if (!Number.isInteger(messageMax) || messageMax < 1 || messageMax > 16000) throw new Error("MASP_MESSAGE_MAX must be an integer in 1..16000")
  const selfDigestMax = Number(env.MASP_SELF_DIGEST_MAX ?? 4000)
  if (!Number.isInteger(selfDigestMax) || selfDigestMax < 1000 || selfDigestMax > 16000) throw new Error("MASP_SELF_DIGEST_MAX must be an integer in 1000..16000")
  const selfDigestNotes = Number(env.MASP_SELF_DIGEST_NOTES ?? 5)
  if (!Number.isInteger(selfDigestNotes) || selfDigestNotes < 0 || selfDigestNotes > 50) throw new Error("MASP_SELF_DIGEST_NOTES must be an integer in 0..50")
  const positive = (name: string, fallback: number): number => {
    const value = Number(env[name] ?? fallback)
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
    return value
  }
  const usage: UsageLimits = {
    warnings: env.MASP_USAGE_WARNINGS !== "off",
    accelFactor: positive("MASP_USAGE_ACCEL_FACTOR", DEFAULT_USAGE_LIMITS.accelFactor),
    accelFloorUncached: positive("MASP_USAGE_ACCEL_FLOOR_UNCACHED", DEFAULT_USAGE_LIMITS.accelFloorUncached),
    accelFloorOutput: positive("MASP_USAGE_ACCEL_FLOOR_OUTPUT", DEFAULT_USAGE_LIMITS.accelFloorOutput),
    growthTokens: positive("MASP_USAGE_GROWTH_TOKENS", DEFAULT_USAGE_LIMITS.growthTokens),
  }
  return {
    host: env.MASP_HOST ?? "127.0.0.1",
    port,
    dataDir: env.MASP_DATA_DIR ?? join(homedir(), ".masp"),
    allowRemote: env.MASP_ALLOW_REMOTE === "1",
    logLevel: level,
    activeWindowMin,
    rosterMax: Math.min(1000, Math.max(1, Number(env.MASP_ROSTER_MAX ?? 200) || 200)),
    mcp: env.MASP_MCP !== "0",
    dispatchWaitMaxS: Math.min(120, Math.max(0, Number(env.MASP_DISPATCH_WAIT_MAX_S ?? 30) || 30)),
    subspaceMaxMembers,
    messageMax,
    selfDigestMax,
    selfDigestNotes,
    usage,
    opt: optLimitsFromEnv(env),
    roomUnattendedTokens: positive("MASP_ROOM_UNATTENDED_TOKENS", ROOM_UNATTENDED_TOKENS),
    connectors: { minAgeS: env.MASP_SHARE_MIN_AGE_S !== undefined && /^\d+$/.test(env.MASP_SHARE_MIN_AGE_S) ? Number(env.MASP_SHARE_MIN_AGE_S) : 600, startTimeoutS: positive("MASP_CONNECTOR_START_TIMEOUT_S", 30), idleS: positive("MASP_CONNECTOR_IDLE_S", 600), callTimeoutS: Math.min(600, positive("MASP_CONNECTOR_CALL_TIMEOUT_S", 120)), resultMax: positive("MASP_CONNECTOR_RESULT_MAX", 40_000), shareNotice: env.MASP_SHARE_NOTICE !== "off", autoShare: env.MASP_AUTO_SHARE !== "off" },
    ports: {
      enabled: env.MASP_PORTS !== "off", wakesPerHour: positive("MASP_WAKES_PER_HOUR", 6), resume: env.MASP_PORT_RESUME !== "off", concurrency: positive("MASP_PORT_CONCURRENCY", 3),
      budgetPct: env.MASP_PORT_BUDGET_PCT !== undefined && Number(env.MASP_PORT_BUDGET_PCT) > 0 ? Number(env.MASP_PORT_BUDGET_PCT) : null,
    },
  }
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}
