import { afterAll, expect, it } from "vitest"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pruneReleases, releasesDir } from "../src/install/runtime.js"

const temp = mkdtempSync(join(tmpdir(), "masp-prune-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

it("keeps the committed and the previous release, removes older ones and never touches anything outside the releases folder", () => {
  const dir = releasesDir(temp)
  for (const name of ["0.9.0", "0.12.1", "0.12.2", "0.12.3-secrets.1"]) { mkdirSync(join(dir, name, "node_modules"), { recursive: true }); writeFileSync(join(dir, name, "node_modules", "x.js"), "x") }
  writeFileSync(join(dir, "stray-file"), "not a release")
  writeFileSync(join(temp, "masp.db"), "data")

  const removed = pruneReleases(temp, [join(dir, "0.12.3-secrets.1"), join(dir, "0.12.2")])
  expect(removed.sort()).toEqual(["0.12.1", "0.9.0"])
  expect(existsSync(join(dir, "0.12.3-secrets.1"))).toBe(true)
  expect(existsSync(join(dir, "0.12.2"))).toBe(true)
  expect(existsSync(join(dir, "0.9.0"))).toBe(false)
  expect(existsSync(join(dir, "stray-file"))).toBe(true)
  expect(existsSync(join(temp, "masp.db"))).toBe(true)
  expect(pruneReleases(temp, [join(dir, "0.12.3-secrets.1"), join(dir, "0.12.2")])).toEqual([])
  expect(pruneReleases(join(temp, "missing"), [])).toEqual([])
})
