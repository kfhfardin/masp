import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { bundledPluginDir, pluginInstallDir } from "./paths.js"

// Copies the plugin bundled with this package to a stable location and returns that path.
export function installPlugin(env: NodeJS.ProcessEnv = process.env): string {
  const from = bundledPluginDir()
  if (!existsSync(join(from, "index.js"))) {
    throw new Error(`bundled plugin not found at ${from}; this build of masp was not packaged correctly`)
  }
  const to = pluginInstallDir(env)
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) copyFileSync(join(from, name), join(to, name))
  return to
}

export function pluginInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(join(pluginInstallDir(env), "index.js"))
}
