import { expect, it } from "vitest"
import { validateUpdate, type ToolInfo } from "../src/services/connectors.js"

const tool = (name: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolInfo => ({ name, inputSchema: { type: "object", properties, required } })

const current = [
  tool("create_issue", { title: { type: "string" }, state: { type: "string", enum: ["open", "closed"] }, labels: { type: "array" } }, ["title"]),
  tool("list_issues", { repo: { type: "object", properties: { owner: { type: "string" }, name: { type: "string" } }, required: ["owner"] } }),
  tool("legacy_export"),
]

// LLD 15 §6.12: fixed comparisons of two stored tool lists. Nothing is judged.
it("passes an update that keeps every tool in use and only adds", () => {
  const next = [
    tool("create_issue", { title: { type: "string" }, state: { type: "string", enum: ["open", "closed", "draft"] }, labels: { type: "array" }, assignee: { type: "string" } }, ["title"]),
    tool("list_issues", { repo: { type: "object", properties: { owner: { type: "string" }, name: { type: "string" }, host: { type: "string" } }, required: ["owner"] } }),
    tool("search_issues"),
  ]
  expect(validateUpdate(current, next, ["create_issue", "list_issues"])).toEqual({ ok: true, failed: [], dropped: ["legacy_export"] })
})

it("fails when a tool in use is removed, and only reports one nobody used", () => {
  const next = current.filter((item) => item.name !== "legacy_export")
  expect(validateUpdate(current, next, ["legacy_export"])).toEqual({ ok: false, failed: ["tool legacy_export: removed while in use"], dropped: [] })
  expect(validateUpdate(current, next, []).ok).toBe(true)
})

it("fails on each change that would break an existing call", () => {
  const broken = (replacement: ToolInfo) => validateUpdate(current, [replacement, ...current.filter((item) => item.name !== replacement.name)], []).failed
  expect(broken(tool("create_issue", { title: { type: "string" }, state: { type: "string", enum: ["open", "closed"] }, labels: { type: "array" } }, ["title", "state"]))).toEqual(["tool create_issue: field state: newly required"])
  expect(broken(tool("create_issue", { title: { type: "string" }, state: { type: "string", enum: ["open", "closed"] } }, ["title"]))).toEqual(["tool create_issue: field labels: removed"])
  expect(broken(tool("create_issue", { title: { type: "number" }, state: { type: "string", enum: ["open", "closed"] }, labels: { type: "array" } }, ["title"]))).toEqual(["tool create_issue: field title: type changed"])
  expect(broken(tool("create_issue", { title: { type: "string" }, state: { type: "string", enum: ["open"] }, labels: { type: "array" } }, ["title"]))).toEqual(['tool create_issue: field state: value "closed" removed'])
  expect(broken(tool("create_issue", { title: { type: "string", enum: ["a"] }, state: { type: "string", enum: ["open", "closed"] }, labels: { type: "array" } }, ["title"]))).toEqual(["tool create_issue: field title: now limited to fixed values"])
  expect(broken(tool("list_issues", { repo: { type: "object", properties: { owner: { type: "string" } }, required: ["owner", "name"] } }))).toEqual(["tool list_issues: field repo.name: newly required", "tool list_issues: field repo.name: removed"])
})

it("gives the same answer for the same input", () => {
  expect(validateUpdate(current, current, ["create_issue"])).toEqual(validateUpdate(current, current, ["create_issue"]))
  expect(validateUpdate(current, current, ["create_issue"])).toEqual({ ok: true, failed: [], dropped: [] })
})
