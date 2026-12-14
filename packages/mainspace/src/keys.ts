import { DATA_FILES } from "@masp/shared"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { MOVED_STUB, systemVault } from "./services/keystore.js"

// `masp keys export --to <new or empty directory>`: the encryption keys as plain files, for a restore on another machine or
// Windows user, where the system key store that holds them cannot be read. Not core. The files open every sealed value:
// keep them offline. Restoring is copying them into the data directory in place of the marker files.
export function exportKeys(dataDir: string, to: string | undefined, env: NodeJS.ProcessEnv = process.env): number {
  if (!to) { console.error("masp keys export needs --to <new or empty directory>"); return 2 }
  if (existsSync(to) && readdirSync(to).length > 0) { console.error(`${to} is not empty; choose a new directory`); return 2 }
  const vault = systemVault(dataDir, env)
  const found: string[] = []
  mkdirSync(to, { recursive: true, mode: 0o700 })
  for (const name of [DATA_FILES.secretKey, DATA_FILES.connectorKey]) {
    const path = join(dataDir, name)
    const plain = existsSync(path) ? readFileSync(path, "utf8") : undefined
    const text = plain !== undefined && plain !== MOVED_STUB ? plain : vault?.read(name)
    if (text === undefined) continue
    writeFileSync(join(to, name), text, { mode: 0o600, flag: "wx" })
    found.push(name)
  }
  if (env.MASP_SECRET_KEY) console.log("MASP_SECRET_KEY is set: that key is the operator's and is not exported.")
  console.log(found.length ? `exported ${found.join(", ")} to ${to}. They open every secret and sealed room: keep them offline. To restore, copy them into the data directory with MainSpace stopped.` : "no encryption key exists yet")
  return 0
}
