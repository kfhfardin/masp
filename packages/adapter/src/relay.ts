#!/usr/bin/env node
import { loadCatalog } from "./catalog.js"
import { runRelay } from "./relay/server.js"

const origin = new URL(process.env.MASP_SERVER ?? "http://127.0.0.1:8787")
if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("MASP_SERVER must be an HTTP(S) origin without embedded credentials")
await runRelay(origin.origin, loadCatalog().version)
