import { expect, it } from "vitest"
import { fileReferences } from "../src/services/shared-files.js"

it("indexes explicit file labels without changing paths or treating web links as local files", () => {
  const path = String.raw`C:\Users\kfhfa\Downloads\WALLS_REGRESSION_HARNESS_v2.md`
  expect(fileReferences(`Regression Testing: ${path}`)).toEqual([{ label: "Regression Testing", path }])
  expect(fileReferences("Report: /home/user/report with spaces.md")).toEqual([{ label: "Report", path: "/home/user/report with spaces.md" }])
  expect(fileReferences("https://example.com/file.md\nLook at C:\\example.txt\n\\\\server\\share\\file")).toEqual([])
})
