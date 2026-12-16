import { afterAll, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { keepLegacyAdapterName } from "../src/install/runtime.js"

const temp = mkdtempSync(join(tmpdir(), "masp-legacy-name-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const installed = (runtime: string, manifest: Record<string, unknown>) => {
  const root = join(temp, runtime, "node_modules", "@kfhfardin", "masp-adapter")
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest))
  return { runtime: join(temp, runtime), read: () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown> }
}

it("gives the installed adapter the name relays from 0.12.5 and earlier accept, and changes nothing else", () => {
  const release = installed("public", { name: "@masp-ai/adapter", version: "0.12.9", bin: { "masp-adapter": "dist/cli.js" } })
  expect(keepLegacyAdapterName(release.runtime)).toBe(true)
  expect(release.read()).toEqual({ name: "@kfhfardin/masp-adapter", version: "0.12.9", bin: { "masp-adapter": "dist/cli.js" } })
  // a second run, or a release that already has the old name, is left as it is
  expect(keepLegacyAdapterName(release.runtime)).toBe(false)
})

it("leaves a package that is not the adapter alone, so the release check still refuses it", () => {
  const server = installed("server", { name: "@masp-ai/server", version: "0.12.9" })
  expect(keepLegacyAdapterName(server.runtime)).toBe(false)
  expect(server.read().name).toBe("@masp-ai/server")
})
