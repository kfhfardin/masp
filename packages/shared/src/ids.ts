import { randomBytes, randomUUID } from "node:crypto"

export const ID_PREFIX = {
  principal: "prn_",
  agent: "agt_",
  event: "evt_",
  dispatch: "dsp_",
} as const

// UUIDv7: 48-bit unix ms timestamp, version nibble 7, 74 random bits. Sorts by creation time.
export function uuidv7(now = Date.now()): string {
  const ts = BigInt(now)
  const b = randomBytes(10)
  const hex = [
    ts.toString(16).padStart(12, "0"),
    "7" + b.subarray(0, 2).toString("hex").slice(1),
    ((b[2]! & 0x3f) | 0x80).toString(16).padStart(2, "0") + b.subarray(3, 4).toString("hex"),
    b.subarray(4, 10).toString("hex"),
  ]
  return `${hex[0]!.slice(0, 8)}-${hex[0]!.slice(8, 12)}-${hex[1]}-${hex[2]}-${hex[3]}`
}

export function agentID(): string {
  return ID_PREFIX.agent + uuidv7()
}

export function eventID(): string {
  return ID_PREFIX.event + uuidv7()
}

export function dispatchID(): string {
  return ID_PREFIX.dispatch + uuidv7()
}

export function isAgentID(s: unknown): s is string {
  return typeof s === "string" && s.startsWith(ID_PREFIX.agent)
}

export const LOCAL_PRINCIPAL_ID = `${ID_PREFIX.principal}local`

export { randomUUID }
