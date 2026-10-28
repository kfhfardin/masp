#!/usr/bin/env node
import { serve } from "@hono/node-server"
import { mkdirSync, readFileSync } from "node:fs"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { configFromEnv, isLoopback, type LogLevel } from "./config.js"
import { SqliteRepository } from "./db/sqlite.js"
import { createApp } from "./server.js"
import { Ledger } from "./services/ledger.js"
import { RegistryService } from "./services/registry.js"

const here = dirname(fileURLToPath(import.meta.url))
const VERSION = (JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { version: string }).version

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

function main(argv: string[]): void {
  const command = argv[0] ?? "serve"
  if (command === "--version" || command === "-v") {
    console.log(VERSION)
    return
  }
  if (command !== "serve") {
    console.error(`usage: masp serve\n       masp --version`)
    process.exit(2)
  }

  const config = configFromEnv()
  const log = (line: Record<string, unknown>) => {
    const level = (line.level as LogLevel | undefined) ?? "info"
    if (ORDER[level] < ORDER[config.logLevel]) return
    console.log(JSON.stringify({ ts: new Date().toISOString(), ...line }))
  }

  if (!isLoopback(config.host) && !config.allowRemote) {
    console.error(
      `Box 1 has no authentication; refusing to bind to ${config.host} without MASP_ALLOW_REMOTE=1.`,
    )
    process.exit(2)
  }
  if (!isLoopback(config.host)) {
    log({ level: "warn", msg: "binding to a non-loopback address with no authentication", host: config.host })
  }

  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const dbPath = join(config.dataDir, "masp.db")
  const repo = SqliteRepository.open(dbPath)
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, safeUsername(), Date.now())

  const registry = new RegistryService(repo, new Ledger(repo))
  const app = createApp({ registry, version: VERSION, log })

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
    console.log(`MainSpace ${VERSION} listening on http://${config.host}:${config.port}  (data: ${dbPath})`)
  })

  const shutdown = () => {
    server.close()
    repo.close()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

function safeUsername(): string {
  try {
    return userInfo().username
  } catch {
    return "local"
  }
}

main(process.argv.slice(2))
