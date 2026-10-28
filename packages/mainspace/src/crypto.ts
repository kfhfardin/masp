import { createHash, randomBytes } from "node:crypto"

export const KEY_PREFIX = "mk_"

export function mintKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url")
}

export function sha256hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex")
}
