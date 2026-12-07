import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto"

// LLD 15 §6.2 and §9.4: a credential value is stored once, sealed, and told apart by a keyed hash.

/** HMAC-SHA-256 of a value under the fingerprint key: equal values compare equal without the value being stored or shown. */
export function secretFingerprint(fingerprintKey: Buffer, value: string): string {
  return createHmac("sha256", fingerprintKey).update(value, "utf8").digest("hex")
}

/** AES-256-GCM with the fingerprint as additional authenticated data, so a ciphertext put under another fingerprint does not open. */
export function sealValue(sealKey: Buffer, fingerprint: string, value: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", sealKey, iv)
  cipher.setAAD(Buffer.from(fingerprint, "utf8"))
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")
}

export function openValue(sealKey: Buffer, fingerprint: string, sealed: string): string {
  const raw = Buffer.from(sealed, "base64")
  const decipher = createDecipheriv("aes-256-gcm", sealKey, raw.subarray(0, 12))
  decipher.setAAD(Buffer.from(fingerprint, "utf8"))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")
}
