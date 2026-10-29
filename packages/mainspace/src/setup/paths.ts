import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function home(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME ?? env.USERPROFILE ?? homedir()
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MASP_DATA_DIR ?? join(home(env), ".masp")
}

// OpenCode's global config: $XDG_CONFIG_HOME/opencode or ~/.config/opencode, on every OS.
export function openCodeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME ?? join(home(env), ".config"), "opencode")
}

export function openCodeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(openCodeConfigDir(env), "opencode.jsonc")
}

// Where setup installs the plugin so the path in opencode.jsonc survives npx cache cleanups and package upgrades.
export function pluginInstallDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dataDir(env), "plugin")
}

// The plugin bundle shipped inside this package: dist/plugin next to dist/cli.js.
export function bundledPluginDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "plugin")
}

export function cliPath(): string {
  return fileURLToPath(import.meta.url)
}
