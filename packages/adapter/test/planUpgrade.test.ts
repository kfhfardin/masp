import { expect, it } from "vitest"
import { join } from "node:path"
import { planUpgrade } from "../src/relay/upgrade.js"

const releases = join("data", "runtime", "releases")
const dist = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp-adapter", "dist")
const has = (...runtimes: string[]) => (path: string) => runtimes.some((runtime) => path === join(dist(runtime), "relay-engine.js"))

it("moves a running relay only to a different installed release that ships a relay engine", () => {
  const old = join(releases, "0.11.2"), next = join(releases, "0.11.3")
  const input = { currentDist: dist(old), state: { runtime: next }, releases, exists: has(old, next) }
  expect(planUpgrade(input)).toEqual({ dist: dist(next) })
  // already running that release, or the installation names none, or that release has no engine yet: stay put
  expect(planUpgrade({ ...input, state: { runtime: old } })).toBeUndefined()
  expect(planUpgrade({ ...input, state: undefined })).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: "" } })).toBeUndefined()
  expect(planUpgrade({ ...input, exists: has(old) })).toBeUndefined()
  // a symlinked or aliased route to the running release is the same release, not an upgrade
  const alias = join(releases, "alias")
  const canonical = (path: string) => path.replace(alias, old)
  expect(planUpgrade({ ...input, state: { runtime: alias }, exists: has(alias, old, next), canonical })).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: alias }, exists: has(alias, old, next) })?.dist).toBe(dist(alias))
})

it("never leaves the managed releases directory, whatever the state names", () => {
  const old = join(releases, "0.11.2")
  const input = { currentDist: dist(old), releases, exists: () => true }
  // a release elsewhere, a sibling tree, a nested directory, a climb out of the directory, the directory itself
  for (const runtime of [join("elsewhere", "0.11.3"), join("data", "runtime", "0.11.3"), join(releases, "0.11.3", "inner"), join(releases, "..", "0.11.3"), releases]) {
    expect(planUpgrade({ ...input, state: { runtime } }), runtime).toBeUndefined()
  }
  // an alias that really resolves outside the directory is judged by where it resolves
  const alias = join(releases, "0.11.3")
  expect(planUpgrade({ ...input, state: { runtime: alias }, canonical: (path) => path.replace(alias, join("elsewhere", "0.11.3")) })).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: alias } })).toEqual({ dist: dist(alias) })
})
