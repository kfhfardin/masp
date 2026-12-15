// Values MainSpace and the adapters must agree on, defined once. Tunables that only one side uses live with that side:
// the server's in `mainspace/src/config.ts` (`DEFAULTS`), the adapters' in `adapter-core/src/defaults.ts`.
import { homedir } from "node:os"
import { join, resolve } from "node:path"

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

// Where a local MainSpace listens unless MASP_HOST / MASP_PORT say otherwise, and the origin adapters use unless
// MASP_SERVER says otherwise.
export const DEFAULT_HOST = "127.0.0.1"
export const DEFAULT_PORT = 8787
export const DEFAULT_SERVER = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`

// This machine itself: `localhost`, IPv6 `::1` (with or without the brackets a URL puts around it) and the whole IPv4
// loopback block 127.0.0.0/8. A Host header, a bind address and a URL's hostname all use this one rule.
const LOOPBACK_V4 = /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/
export const isLoopbackHost = (hostname: string | undefined): boolean => {
  const name = (hostname ?? "").trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
  return name === "localhost" || name === "::1" || LOOPBACK_V4.test(name)
}
export const isLoopbackUrl = (url: string | URL | undefined): boolean => {
  try { return url !== undefined && isLoopbackHost(new URL(url).hostname) } catch { return false }
}

// The data directory (MASP_DATA_DIR, else ~/.masp), and the files in it that more than one package reads or writes.
export const DATA_DIR_NAME = ".masp"
export const DATA_FILES = {
  db: "masp.db",
  pid: "masp.pid",
  ownerKey: "owner.key",
  secretKey: "secret.key",
  connectorKey: "connector.key",
  installDir: "install",
  installState: "state.json",
  runtimeDir: "runtime",
  auth: "auth.json",
} as const
export const userHome = (env: NodeJS.ProcessEnv = process.env): string => env.HOME ?? env.USERPROFILE ?? homedir()
export const maspDataDir = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.MASP_DATA_DIR ?? join(userHome(env), DATA_DIR_NAME))

// LLD 12 §8.1: the size, in tokens, MainSpace assumes for a compaction's summary; the adapters' close-out arithmetic uses
// the same number.
export const COMPACTION_SUMMARY_TOKENS = 5_000
// Prompt-cache lifetimes: the default tier and the one-hour tier, in seconds.
export const CACHE_TTL_DEFAULT_S = 300
export const CACHE_TTL_LONG_S = 3_600
// The longest a shared connector call may run (MASP_CONNECTOR_CALL_TIMEOUT_S is capped here); host tool timeouts and the
// relay's per-call wait are set from it.
export const CONNECTOR_CALL_MAX_S = 600
