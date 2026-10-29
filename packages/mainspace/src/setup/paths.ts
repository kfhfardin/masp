import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Platform } from "@masp/shared"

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

// Where setup installs each adapter so the path in the platform's config survives npx cache cleanups and
// package upgrades: ~/.masp/<platform>/.
export function adapterInstallDir(platform: Platform, env: NodeJS.ProcessEnv = process.env): string {
  return join(dataDir(env), platform)
}

export function pluginInstallDir(env: NodeJS.ProcessEnv = process.env): string {
  return adapterInstallDir("opencode", env)
}

// The adapter bundles shipped inside this package: dist/adapters/<platform> next to dist/cli.js.
export function bundledAdapterDir(platform: Platform): string {
  return join(dirname(fileURLToPath(import.meta.url)), "adapters", platform)
}

export function bundledPluginDir(): string {
  return bundledAdapterDir("opencode")
}

export function cliPath(): string {
  return fileURLToPath(import.meta.url)
}
