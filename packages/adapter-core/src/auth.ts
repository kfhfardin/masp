import { DATA_FILES } from "@masp/shared"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Platform } from "@masp/shared"

export function adapterHeaders(platform: Platform, dataDir: string, server: string): (agentID?: string) => Record<string, string> {
  return (agentID) => {
    // Credentials installed beside adapter state are bound to one configured MainSpace origin.
    try {
      const config = JSON.parse(readFileSync(join(dataDir, platform, DATA_FILES.auth), "utf8")) as { server: string; token: string }
      if (new URL(config.server).origin !== new URL(server).origin) return {}
      return { authorization: `Bearer ${config.token}`, ...(agentID ? { "x-masp-agent": agentID } : {}) }
    } catch { return {} }
  }
}
