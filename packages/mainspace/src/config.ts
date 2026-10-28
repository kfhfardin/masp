import { homedir } from "node:os"
import { join } from "node:path"

export type LogLevel = "debug" | "info" | "warn" | "error"

export interface Config {
  host: string
  port: number
  dataDir: string
  allowRemote: boolean
  logLevel: LogLevel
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
  return {
    host: env.MASP_HOST ?? "127.0.0.1",
    port,
    dataDir: env.MASP_DATA_DIR ?? join(homedir(), ".masp"),
    allowRemote: env.MASP_ALLOW_REMOTE === "1",
    logLevel: level,
  }
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}
