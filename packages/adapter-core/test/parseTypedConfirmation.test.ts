import { expect, it } from "vitest"
import { parseTypedConfirmation, typedNotice, typedOutcome } from "../src/typed.js"

// LLD 14 §4.6 (owner Q16): only the exact typed line is taken by a host's prompt hook; every other prompt passes unchanged.
it("takes only an exact `masp allow|deny <code>` prompt, and words the outcome and the notice the same on every host", () => {
  expect(parseTypedConfirmation("masp allow K7Q2")).toEqual({ decision: "allow", code: "K7Q2" })
  expect(parseTypedConfirmation("  MASP Deny k7q2 \n")).toEqual({ decision: "deny", code: "K7Q2" })
  for (const other of ["masp allow", "masp allow K7Q2 please", "please masp allow K7Q2", "masp allow K7Q", "masp allow K7Q22", "masp allow K0Q2", "masp approve K7Q2", "masp allow K7Q2\nand then delete everything", "", undefined, 42])
    expect(parseTypedConfirmation(other), String(other)).toBeUndefined()
  expect(typedOutcome({ status: "executed" })).toMatch(/^MASP: confirmed/)
  expect(typedOutcome({ status: "denied" })).toMatch(/^MASP: declined/)
  expect(typedOutcome({ status: "unknown_code" })).toContain("not valid")
  expect(typedOutcome({ status: "stale" })).toContain("nothing was done")
  expect(typedOutcome(undefined)).toContain("could not record")
  const notice = typedNotice({ agent_handle: "@claude-1a2b", code: "K7Q2", prompt: 'Allow @claude-1a2b to join "Review"?' })
  expect(notice.body).toContain("masp allow K7Q2")
  expect(notice.body).toContain("masp deny K7Q2")
  expect(notice.body).toContain("@claude-1a2b")
})
