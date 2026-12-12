import { expect, it } from "vitest"
import type { ConnectorDefinition } from "@masp/shared"
import { planInstance } from "../src/services/runtime.js"

// LLD 15 §6.3: one copy serves many Agents; the mode says what separates copies.
const stdio = (instance?: "shared" | "space" | "agent"): ConnectorDefinition => ({ kind: "stdio", command: "srv", args: [], env: {}, ...(instance ? { instance } : {}) })
const http: ConnectorDefinition = { kind: "http", url: "https://mcp.example.com/mcp", auth: "none" }
const a = { id: "agt_a", directory: "C:/src/app", space: "c:/src/app" }, b = { id: "agt_b", directory: "C:/src/app", space: "c:/src/app" }, c = { id: "agt_c", directory: "C:/src/other", space: "c:/src/other" }

it("runs a URL once for the machine and a command once per space, in that space's directory", () => {
  expect(planInstance("con_1", 2, http, a)).toEqual({ key: "con_1|2|shared", connectorKey: "con_1", mode: "shared", cwd: undefined })
  expect(planInstance("con_1", 2, http, c).key).toBe("con_1|2|shared")
  expect(planInstance("con_1", 2, stdio(), a)).toEqual({ key: "con_1|2|space|c:/src/app", connectorKey: "con_1", mode: "space", cwd: "C:/src/app" })
  expect(planInstance("con_1", 2, stdio(), b).key).toBe(planInstance("con_1", 2, stdio(), a).key)
  expect(planInstance("con_1", 2, stdio(), c).key).toBe("con_1|2|space|c:/src/other")
})

it("follows the definition's own mode, and gives a new revision a copy of its own", () => {
  expect(planInstance("con_1", 2, stdio("shared"), a)).toMatchObject({ key: "con_1|2|shared", cwd: undefined })
  expect(planInstance("con_1", 2, stdio("agent"), a)).toMatchObject({ key: "con_1|2|agent|agt_a", cwd: "C:/src/app" })
  expect(planInstance("con_1", 2, stdio("agent"), b).key).toBe("con_1|2|agent|agt_b")
  expect(planInstance("con_1", 3, stdio(), a).key).not.toBe(planInstance("con_1", 2, stdio(), a).key)
})
