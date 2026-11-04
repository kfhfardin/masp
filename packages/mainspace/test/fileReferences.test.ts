import { expect, it } from "vitest"
import { fileReferences } from "../src/services/shared-files.js"

it("indexes explicit file labels without changing paths or treating web links as local files", () => {
  const path = String.raw`C:\Users\kfhfa\Downloads\WALLS_REGRESSION_HARNESS_v2.md`
  expect(fileReferences(`Regression Testing: ${path}`)).toEqual([{ label: "Regression Testing", path }])
  expect(fileReferences("Report: /home/user/report with spaces.md")).toEqual([{ label: "Report", path: "/home/user/report with spaces.md" }])
  expect(fileReferences("https://example.com/file.md\nLook at C:\\example.txt\n\\\\server\\share\\file")).toEqual([])
})

it("does not index a prose sentence that merely contains a slash, a semicolon or a URL as a file", () => {
  expect(fileReferences("2. packages/mainspace/src/routes/approvals.ts: /v1/auth/human uses sameOrigin; the cookie is now Path=/v1")).toEqual([])
  expect(fileReferences("Note: /v1/agents/x/recovery returns {delivered: true}")).toEqual([])
  expect(fileReferences("Docs: /home/u/a<b>.md")).toEqual([])
  expect(fileReferences("Docs: /home/u/spec.md\nLog: /var/log/masp.log")).toEqual([{ label: "Docs", path: "/home/u/spec.md" }, { label: "Log", path: "/var/log/masp.log" }])
})
