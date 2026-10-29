import type { AdapterHarness } from "./harness.js"
import { opencode } from "./opencode.js"

export * from "./harness.js"

const all: AdapterHarness[] = [opencode]

// MASP_HARNESSES=opencode,claude-code selects which harnesses a CI job runs; default: every one that is available.
const wanted = process.env.MASP_HARNESSES?.split(",").map((s) => s.trim()).filter(Boolean)
export const harnesses: AdapterHarness[] = all.filter((h) => !wanted || wanted.includes(h.platform))
