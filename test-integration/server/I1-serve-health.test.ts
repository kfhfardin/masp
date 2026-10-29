import { afterAll, beforeAll, expect, it } from "vitest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I1: the built masp serve boots, migrates a fresh database, and answers /healthz", async () => {
  const res = await fetch(`${server.baseUrl}/healthz`)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, version: expect.any(String), db: "ok" })
  expect(res.headers.get("x-masp-version")).toMatch(/^\d+\.\d+\.\d+/)
  expect(existsSync(join(server.dataDir, "masp.db"))).toBe(true)
})
