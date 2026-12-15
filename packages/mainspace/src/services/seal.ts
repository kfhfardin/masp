import { DATA_FILES } from "@masp/shared"
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto"
import { protectedKeyText, systemVault } from "./keystore.js"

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

export type ConnectorKeys = { seal: Buffer; fingerprint: Buffer }

/**
 * The connector seal key and the separate fingerprint key: connector.key in the system key store (a file in
 * MASP_DATA_DIR with MASP_KEY_STORE=file), created on first use. Read on first need, so a MainSpace that never shares a
 * connector creates nothing.
 */
export function lazyConnectorKeys(dataDir: string, env: NodeJS.ProcessEnv = process.env): () => ConnectorKeys {
  let keys: ConnectorKeys | undefined
  const parse = (text: string): ConnectorKeys => {
    const [seal, fingerprint] = text.trim().split(/\s+/).map((part) => Buffer.from(part, "base64url"))
    if (seal?.length !== 32 || fingerprint?.length !== 32) throw new Error("connector.key must hold two 32-byte keys")
    return { seal, fingerprint }
  }
  const create = () => [randomBytes(32), randomBytes(32)].map((key) => key.toString("base64url") + "\n").join("")
  return () => keys ??= parse(protectedKeyText(DATA_FILES.connectorKey, dataDir, create, systemVault(dataDir, env)))
}
