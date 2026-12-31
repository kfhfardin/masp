import { afterAll, beforeAll, expect, it } from "vitest"
import { existsSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

// node:http, not fetch: a browser-origin request carries Host, Origin and Sec-Fetch-Site that fetch will not let a script set.
const raw = (path: string, headers: Record<string, string> = {}, method = "GET") => new Promise<number>((resolve, reject) => {
  const url = new URL(server.baseUrl)
  const req = request({ host: url.hostname, port: url.port, path, method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)) })
  req.on("error", reject)
  req.end()
})

it("I1: a request body beyond any valid size is refused before it is read", async () => {
  const big = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(300_000) })
  expect(big.status).toBe(413)
  expect(await big.json()).toEqual({ error: "PAYLOAD_TOO_LARGE" })
  const small = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
  expect(small.status).toBe(401)
})

it("I1: a page in the user's browser cannot reach MainSpace through a rebound name, another site or another port", async () => {
  const port = new URL(server.baseUrl).port
  expect(await raw("/v1/agents")).toBe(200)
  expect(await raw("/v1/agents", { host: "localhost:" + port })).toBe(200)
  expect(await raw("/v1/agents", { host: "[::1]:" + port })).toBe(200)
  expect(await raw("/v1/agents", { "sec-fetch-site": "same-origin" })).toBe(200)
  expect(await raw("/v1/agents", { origin: server.baseUrl })).toBe(200)
  for (const path of ["/v1/agents", "/v1/roster", "/v1/principal", "/mcp", "/"]) {
    expect(await raw(path, { host: "rebound.example:" + port }, path === "/mcp" ? "POST" : "GET"), path + " rebound").toBe(403)
  }
  expect(await raw("/v1/agents", { "sec-fetch-site": "cross-site" })).toBe(403)
  expect(await raw("/v1/agents", { "sec-fetch-site": "same-site" })).toBe(403)
  expect(await raw("/v1/agents", { origin: "https://evil.example" })).toBe(403)
  expect(await raw("/v1/agents", { origin: "http://127.0.0.1:1" })).toBe(403)
  expect(await raw("/healthz", { host: "rebound.example" })).toBe(403)
})

it("I1: the built masp serve boots, migrates a fresh database, and answers /healthz", async () => {
  const res = await fetch(`${server.baseUrl}/healthz`)
  expect(res.status).toBe(200)
  // A fresh data directory has no embedding installed, so rules and skills are searched by words (LLD 17 §8.5).
  expect(await res.json()).toEqual({ ok: true, version: expect.any(String), db: "ok", search: "words" })
  expect(res.headers.get("x-masp-version")).toMatch(/^\d+\.\d+\.\d+/)
  expect(existsSync(join(server.dataDir, "masp.db"))).toBe(true)
})
