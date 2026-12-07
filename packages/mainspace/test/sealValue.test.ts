import { randomBytes } from "node:crypto"
import { expect, it } from "vitest"
import { openValue, sealValue, secretFingerprint } from "../src/services/seal.js"

const sealKey = randomBytes(32)
const fingerprintKey = randomBytes(32)

// LLD 15 §6.2 and §9.4: one sealed copy per value, told apart by a keyed hash.
it("seals a value so that it opens only under its own fingerprint and key", () => {
  const fingerprint = secretFingerprint(fingerprintKey, "ghp_secret")
  const sealed = sealValue(sealKey, fingerprint, "ghp_secret")
  expect(sealed).not.toContain("ghp_secret")
  expect(openValue(sealKey, fingerprint, sealed)).toBe("ghp_secret")
  expect(sealValue(sealKey, fingerprint, "ghp_secret")).not.toBe(sealed)
  expect(() => openValue(sealKey, secretFingerprint(fingerprintKey, "other"), sealed)).toThrow()
  expect(() => openValue(randomBytes(32), fingerprint, sealed)).toThrow()
})

it("gives equal values one fingerprint, different values different ones, and nothing without the key", () => {
  expect(secretFingerprint(fingerprintKey, "abc")).toBe(secretFingerprint(fingerprintKey, "abc"))
  expect(secretFingerprint(fingerprintKey, "abc")).not.toBe(secretFingerprint(fingerprintKey, "abd"))
  expect(secretFingerprint(randomBytes(32), "abc")).not.toBe(secretFingerprint(fingerprintKey, "abc"))
  expect(secretFingerprint(fingerprintKey, "abc")).toMatch(/^[0-9a-f]{64}$/)
})
