#!/usr/bin/env node
import { dist, loadCatalog } from "./catalog.js"
import { runRelay } from "./relay/server.js"
import { pathToFileURL } from "node:url"
import { join } from "node:path"

const origin = new URL(process.env.MASP_SERVER ?? "http://127.0.0.1:8787")
if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("MASP_SERVER must be an HTTP(S) origin without embedded credentials")
const binding = process.env.MASP_RELAY_PLATFORM === "codex"
  ? await import(pathToFileURL(join(dist, "adapters/codex/binding.js")).href) as { bindCall: (meta: unknown, input: Record<string, unknown>) => Promise<Record<string, unknown>> }
  : undefined
await runRelay(origin.origin, loadCatalog().version, binding?.bindCall)
