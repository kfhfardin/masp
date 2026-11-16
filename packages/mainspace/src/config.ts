import { homedir } from "node:os"
import { join } from "node:path"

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
}

export interface UsageLimits {
  warnings: boolean
  accelFactor: number
  accelFloorUncached: number
  accelFloorOutput: number
  growthTokens: number
}

export const DEFAULT_USAGE_LIMITS: UsageLimits = { warnings: true, accelFactor: 3, accelFloorUncached: 200_000, accelFloorOutput: 50_000, growthTokens: 60_000 }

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
  }
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}
