import { claudeCode } from "./claude-code.js"
import type { AdapterHarness } from "./harness.js"
import { opencode } from "./opencode.js"
import { codex } from "./codex.js"

export * from "./harness.js"

const all: AdapterHarness[] = [opencode, claudeCode, codex]

// Harnesses whose runs of the adapter duty tests are not yet approved in TESTING.md (T6). They run only when named
// explicitly in MASP_HARNESSES, never by default or in CI. Remove a platform from this list when its rows are approved.
const pendingApproval: AdapterHarness["platform"][] = []

// MASP_HARNESSES=opencode,claude-code selects which harnesses a run uses; default: every approved one that is available.
const wanted = process.env.MASP_HARNESSES?.split(",").map((s) => s.trim()).filter(Boolean)
export const harnesses: AdapterHarness[] = all.filter((h) => (wanted ? wanted.includes(h.platform) : !pendingApproval.includes(h.platform)))
export const legacySetupHarnesses = harnesses.filter(h => h.platform !== "codex")
