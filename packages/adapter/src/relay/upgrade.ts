import { join, resolve } from "node:path"
import type { InstallState } from "../install/state.js"
import { withinReleases } from "../install/runtime.js"

export interface UpgradeInput {
  // The release directory (its `dist`) the running engine was loaded from.
  currentDist: string
  // The managed installation's state, already parsed against the InstallState schema; anything else is undefined.
  state: Pick<InstallState, "runtime"> | undefined
  // The only directory a release may live in: `<data>/runtime/releases`.
  releases: string
  exists(path: string): boolean
  // The real path of a location, so a symlinked or aliased route to the running release is recognized as the same release.
  canonical?: (path: string) => string
}

const same = (a: string, b: string, canonical: (path: string) => string) => {
  const [x, y] = [resolve(canonical(a)), resolve(canonical(b))]
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y
}

// Decides whether a running relay should move to a different installed release: the installation names a release other
// than the one the relay runs, that release is a direct child of the managed releases directory, and it ships a relay
// engine. Pure; the shell verifies the release's files and loads it. The relay's server origin is fixed for the life of
// the process: the state never redirects a running relay.
export function planUpgrade(input: UpgradeInput): { dist: string } | undefined {
  const runtime = input.state?.runtime
  if (typeof runtime !== "string" || !runtime) return undefined
  const canonical = input.canonical ?? ((path) => path)
  if (!withinReleases(runtime, input.releases, canonical)) return undefined
  const dist = join(runtime, "node_modules", "@kfhfardin", "masp-adapter", "dist")
  if (same(dist, input.currentDist, canonical) || !input.exists(join(dist, "relay-engine.js"))) return undefined
  return { dist }
}
