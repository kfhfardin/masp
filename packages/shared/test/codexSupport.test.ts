import { expect, it } from "vitest"
import { CODEX_LATEST_TESTED, CODEX_TESTED, codexSupport } from "../src/codex.js"

it("accepts every Codex engine from the floor on, marks the verified ones and refuses older or malformed versions", () => {
  for (const version of CODEX_TESTED) expect(codexSupport(version)).toBe("tested")
  expect(CODEX_LATEST_TESTED).toBe(CODEX_TESTED[CODEX_TESTED.length - 1])
  for (const version of ["0.165.0", "0.165.1", "0.167.0-alpha.1", "0.200.3", "1.0.0"]) expect(codexSupport(version), version).toBe("untested")
  for (const version of ["0.164.9", "0.100.0", "0.164.0-alpha.9", "", "codex-cli 0.166.0", "latest", "0.166"]) expect(codexSupport(version), version).toBe("unsupported")
  expect(codexSupport(undefined)).toBe("unsupported")
})
