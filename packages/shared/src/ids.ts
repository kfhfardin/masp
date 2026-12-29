import { randomBytes, randomUUID } from "node:crypto"

export const ID_PREFIX = {
  principal: "prn_",
  agent: "agt_",
  event: "evt_",
  dispatch: "dsp_",
  subspace: "sub_",
  message: "msg_",
  secret: "sec_",
  invitation: "inv_",
  request: "req_",
  usageWarning: "uwn_",
  connector: "con_",
  connectorRevision: "crv_",
  connectorShare: "csh_",
  globalSecret: "gsc_",
  portJob: "pjb_",
  portItem: "pit_",
  portWake: "pwk_",
  portSession: "pts_",
  rule: "rul_",
  ruleRevision: "rrv_",
  skill: "skl_",
  skillRevision: "srv_",
  registryConflict: "cfl_",
  skillReport: "srp_",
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

export function subspaceID(): string {
  return ID_PREFIX.subspace + uuidv7()
}

export function messageID(): string {
  return ID_PREFIX.message + uuidv7()
}

export function secretID(): string {
  return ID_PREFIX.secret + uuidv7()
}

export function invitationID(): string {
  return ID_PREFIX.invitation + uuidv7()
}

export function requestID(): string {
  return ID_PREFIX.request + uuidv7()
}

export function usageWarningID(): string {
  return ID_PREFIX.usageWarning + uuidv7()
}

// LLD 15: a connector's stable key, one of its revisions, one share request.
export function connectorKey(): string {
  return ID_PREFIX.connector + uuidv7()
}

export function connectorRevisionID(): string {
  return ID_PREFIX.connectorRevision + uuidv7()
}

export function connectorShareID(): string {
  return ID_PREFIX.connectorShare + uuidv7()
}

// LLD 15 §9.5: one revision of a global secret.
export function globalSecretID(): string {
  return ID_PREFIX.globalSecret + uuidv7()
}

// LLD 16: a Port job, an item it leaves for the thread, a wake of the thread, a Port session.
export function portJobID(): string {
  return ID_PREFIX.portJob + uuidv7()
}

export function portItemID(): string {
  return ID_PREFIX.portItem + uuidv7()
}

export function portWakeID(): string {
  return ID_PREFIX.portWake + uuidv7()
}

export function portSessionID(): string {
  return ID_PREFIX.portSession + uuidv7()
}

export function isAgentID(s: unknown): s is string {
  return typeof s === "string" && s.startsWith(ID_PREFIX.agent)
}

export const LOCAL_PRINCIPAL_ID = `${ID_PREFIX.principal}local`

export { randomUUID }
