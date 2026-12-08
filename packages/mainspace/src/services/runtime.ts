import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SEALED_MARK, type ConnectorDefinition } from "@masp/shared"
import type { ConnectorProbe } from "./catalog.js"
import type { ToolInfo } from "./connectors.js"

// LLD 15 §6.3: starting a connector. This file holds the one start at a share (the validation of §6.12: it comes up
// and makes its connection); running instances for calls follow with ConnectorRuntime.

export type Launch = { kind: "stdio"; command: string; args: string[]; env: Record<string, string> } | { kind: "http"; url: string; headers: Record<string, string> }

/**
 * Puts the sealed values back where `normalizeEntry` took them from: an env or header value, an argument, the URL's
 * userinfo or a query value. A sealed slot with no value is an error, never an empty credential.
 */
export function materialize(definition: ConnectorDefinition, values: Record<string, string>): Launch {
  const value = (slot: string): string => {
    const found = values[slot]
    if (found === undefined) throw new Error(`no value for sealed slot ${slot}`)
    return found
  }
  const record = (entries: Record<string, string | { sealed: true }>): Record<string, string> => Object.fromEntries(Object.entries(entries).map(([name, v]) => [name, typeof v === "string" ? v : value(name)]))
  if (definition.kind === "stdio") {
    return { kind: "stdio", command: definition.command, args: definition.args.map((arg, i) => (arg.includes(SEALED_MARK) ? arg.replace(SEALED_MARK, () => value(`arg:${i}`)) : arg)), env: record(definition.env) }
  }
  const url = new URL(definition.url)
  for (const [slot, found] of Object.entries(values)) {
    if (slot === "url:userinfo") {
      const colon = found.indexOf(":")
      url.username = encodeURIComponent(colon < 0 ? found : found.slice(0, colon))
      if (colon >= 0) url.password = encodeURIComponent(found.slice(colon + 1))
    } else if (slot.startsWith("url:query:")) url.searchParams.append(slot.slice("url:query:".length), found)
  }
  return { kind: "http", url: url.toString(), headers: record(definition.headers ?? {}) }
}

const PASSED = ["PATH", "Path", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "SystemRoot", "SystemDrive", "windir", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "PATHEXT", "ComSpec", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"]

/** §6.3: what a connector's process starts with. It does not inherit MainSpace's own environment. */
export function minimalEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(PASSED.flatMap((name) => (env[name] !== undefined ? [[name, env[name]!]] : [])))
}

/** Starts the connector once, alone, in an empty directory of its own; returns its tool list and stops it. */
export function connectorProbe(timeoutMs = 30_000, env: NodeJS.ProcessEnv = process.env): ConnectorProbe {
  return async (definition, values) => {
    const launch = materialize(definition, values)
    const cwd = launch.kind === "stdio" ? mkdtempSync(join(tmpdir(), "masp-connector-")) : undefined
    const transport = launch.kind === "stdio"
      ? new StdioClientTransport({ command: launch.command, args: launch.args, env: { ...minimalEnv(env), ...launch.env }, cwd: cwd!, stderr: "ignore" })
      : new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } })
    const client = new Client({ name: "masp", version: "1" }, { capabilities: {} })
    let timer: NodeJS.Timeout | undefined
    try {
      const listed = (async (): Promise<ToolInfo[]> => {
        await client.connect(transport)
        const tools: ToolInfo[] = []
        let cursor: string | undefined
        do {
          const page = await client.listTools(cursor ? { cursor } : undefined)
          for (const t of page.tools) tools.push({ name: t.name, ...(t.description !== undefined ? { description: t.description } : {}), inputSchema: t.inputSchema, ...(t.annotations !== undefined ? { annotations: t.annotations } : {}) })
          cursor = page.nextCursor
        } while (cursor && tools.length < 2000)
        return tools
      })()
      return await Promise.race([listed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the connector did not answer in time")), timeoutMs) })])
    } finally {
      if (timer) clearTimeout(timer)
      await client.close().catch(() => undefined)
      await transport.close().catch(() => undefined)
      if (cwd) try { rmSync(cwd, { recursive: true, force: true }) } catch { /* a process that is still exiting holds it; the temp directory is the system's */ }
    }
  }
}
