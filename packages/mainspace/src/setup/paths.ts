import { maspDataDir, userHome } from "@masp/shared"
import { fileURLToPath } from "node:url"

export function home(env: NodeJS.ProcessEnv = process.env): string {
  return userHome(env)
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return maspDataDir(env)
}

export function cliPath(): string {
  return fileURLToPath(import.meta.url)
}
