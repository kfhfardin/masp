import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

export function home(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME ?? env.USERPROFILE ?? homedir()
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MASP_DATA_DIR ?? join(home(env), ".masp")
}

export function cliPath(): string {
  return fileURLToPath(import.meta.url)
}
