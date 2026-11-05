import { expect, it } from "vitest"
import { join } from "node:path"
import { planUpgrade } from "../src/relay/upgrade.js"

const dist = (runtime: string) => join(runtime, "node_modules", "@kfhfardin", "masp-adapter", "dist")
const has = (...runtimes: string[]) => (path: string) => runtimes.some((runtime) => path === join(dist(runtime), "relay-engine.js"))

it("moves a running relay only to a different installed release that ships a relay engine", () => {
  const old = join("data", "runtime", "releases", "0.11.2"), next = join("data", "runtime", "releases", "0.11.3")
  const input = { currentDist: dist(old), state: { runtime: next, server: "http://127.0.0.1:8787" }, exists: has(old, next) }
  expect(planUpgrade(input)).toEqual({ dist: dist(next), origin: "http://127.0.0.1:8787" })
  // already running that release, or the installation names none, or that release has no engine yet: stay put
  expect(planUpgrade({ ...input, state: { runtime: old, server: "http://127.0.0.1:8787" } })).toBeUndefined()
  expect(planUpgrade({ ...input, state: undefined })).toBeUndefined()
  expect(planUpgrade({ ...input, state: { server: "http://127.0.0.1:8787" } })).toBeUndefined()
  expect(planUpgrade({ ...input, exists: has(old) })).toBeUndefined()
  // a symlinked or aliased route to the running release is the same release, not an upgrade
  const alias = join("alias", "0.11.2")
  const canonical = (path: string) => path.replace(dist(alias), dist(old))
  expect(planUpgrade({ ...input, state: { runtime: alias, server: "http://127.0.0.1:8787" }, exists: has(alias, old, next), canonical })).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: alias, server: "http://127.0.0.1:8787" }, exists: has(alias, old, next) })?.dist).toBe(dist(alias))
  // an unusable server in the state keeps the relay's own origin; credentials in it are never adopted
  expect(planUpgrade({ ...input, state: { runtime: next, server: "not a url" } })?.origin).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: next, server: "http://u:p@127.0.0.1:8787" } })?.origin).toBeUndefined()
  expect(planUpgrade({ ...input, state: { runtime: next, server: "ftp://127.0.0.1:8787" } })?.origin).toBeUndefined()
})
