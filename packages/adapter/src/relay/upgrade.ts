import { join, resolve } from "node:path"

export interface UpgradeInput {
  // The release directory (its `dist`) the running engine was loaded from.
  currentDist: string
  // The managed installation's state: where the current release lives and which server it pairs with.
  state: { runtime?: unknown; server?: unknown } | undefined
  exists(path: string): boolean
  // The real path of a location, so a symlinked or aliased route to the running release is recognized as the same release.
  canonical?: (path: string) => string
}

const same = (a: string, b: string, canonical: (path: string) => string) => {
  const [x, y] = [resolve(canonical(a)), resolve(canonical(b))]
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y
}

// Decides whether a running relay should move to a newer installed release: the installation names a different release
// than the one the relay runs, and that release ships a relay engine. Pure; the shell does the loading.
export function planUpgrade(input: UpgradeInput): { dist: string; origin: string | undefined } | undefined {
  const runtime = input.state?.runtime
  if (typeof runtime !== "string" || !runtime) return undefined
  const dist = join(runtime, "node_modules", "@kfhfardin", "masp-adapter", "dist")
  if (same(dist, input.currentDist, input.canonical ?? ((path) => path)) || !input.exists(join(dist, "relay-engine.js"))) return undefined
  let origin: string | undefined
  try {
    const url = new URL(String(input.state?.server))
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) origin = url.origin
  } catch { /* keep the origin the relay already has */ }
  return { dist, origin }
}
