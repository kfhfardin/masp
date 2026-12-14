#!/usr/bin/env node
import { DEFAULT_SERVER } from "@masp/shared"
import { runShell } from "./relay/shell.js"

const origin = new URL(process.env.MASP_SERVER ?? DEFAULT_SERVER)
if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("MASP_SERVER must be an HTTP(S) origin without credentials")
await runShell(origin.origin)
