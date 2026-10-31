import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { dataDir } from "./paths.js"

export function adapterSetup(version: string, args: string[]): number {
  const data = dataDir()
  const stateFile = join(data, "install", "state.json")
  if (existsSync(stateFile)) {
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as { version?: string }
    const launcher = join(data, "runtime", "adapter-launcher.cjs")
    if (state.version === version && existsSync(launcher)) {
      return spawnSync(process.execPath, [launcher, "cli", "setup", ...args], { stdio: "inherit", env: process.env }).status ?? 1
    }
  }
  console.log(`Host setup is provided by the universal adapter. Run:\n  npx --yes @kfhfardin/masp-adapter@${version} setup`)
  return 3
}
