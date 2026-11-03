import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// Box 6 Part 2 (LLD 07 §4.3, §6.5): the MainSpace secret key and the only code that touches a secret's value.
// AES-256-GCM, random 12-byte IV, the subspace id and name as additional authenticated data, so a ciphertext
// moved to another row does not decrypt. Layout: iv(12) || tag(16) || data.

export interface SecretKey {
  encrypt(subspaceID: string, name: string, value: string): Buffer
  decrypt(subspaceID: string, name: string, ciphertext: Buffer): string
}

export class AesGcmSecretKey implements SecretKey {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error("secret key must be 32 bytes")
  }

  static random(): AesGcmSecretKey {
    return new AesGcmSecretKey(randomBytes(32))
  }

  // From MASP_SECRET_KEY (base64url, 32 bytes) or MASP_DATA_DIR/secret.key, created 0600 on first use.
  static load(env: NodeJS.ProcessEnv, dataDir: string): AesGcmSecretKey {
    if (env.MASP_SECRET_KEY) return new AesGcmSecretKey(Buffer.from(env.MASP_SECRET_KEY, "base64url"))
    const path = join(dataDir, "secret.key")
    if (existsSync(path)) return new AesGcmSecretKey(Buffer.from(readFileSync(path, "utf8").trim(), "base64url"))
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const key = randomBytes(32)
    try {
      writeFileSync(path, key.toString("base64url") + "\n", { mode: 0o600, flag: "wx" })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      return new AesGcmSecretKey(Buffer.from(readFileSync(path, "utf8").trim(), "base64url"))
    }
    try { chmodSync(path, 0o600) } catch { /* Windows: the ACL of the data dir applies */ }
    return new AesGcmSecretKey(key)
  }

  encrypt(subspaceID: string, name: string, value: string): Buffer {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.key, iv)
    cipher.setAAD(Buffer.from(`${subspaceID}|${name}`, "utf8"))
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data])
  }

  decrypt(subspaceID: string, name: string, ciphertext: Buffer): string {
    const iv = ciphertext.subarray(0, 12)
    const tag = ciphertext.subarray(12, 28)
    const data = ciphertext.subarray(28)
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv)
    decipher.setAAD(Buffer.from(`${subspaceID}|${name}`, "utf8"))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
  }
}

// LLD 09 §15: room content at rest, through the same key. The AAD namespace ("c:" + row binding) never collides
// with secret AAD, which always starts with a sub_ id.
const SEALED_PREFIX = "enc1:"
export function contentCipher(key: SecretKey): { seal(aad: string, text: string): string; open(aad: string, stored: string): string; isSealed(stored: string): boolean } {
  return {
    seal: (aad, text) => SEALED_PREFIX + key.encrypt("c:" + aad, "v", text).toString("base64url"),
    open: (aad, stored) => stored.startsWith(SEALED_PREFIX) ? key.decrypt("c:" + aad, "v", Buffer.from(stored.slice(SEALED_PREFIX.length), "base64url")) : stored,
    isSealed: (stored) => stored.startsWith(SEALED_PREFIX),
  }
}

export function lazySecretKey(env: NodeJS.ProcessEnv, dataDir: string): SecretKey {
  let key: SecretKey | undefined
  const load = () => key ??= AesGcmSecretKey.load(env, dataDir)
  return {
    encrypt: (room, name, value) => load().encrypt(room, name, value),
    decrypt: (room, name, ciphertext) => load().decrypt(room, name, ciphertext),
  }
}
