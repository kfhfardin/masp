import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { LOCAL_PRINCIPAL_ID, PLATFORMS, type Platform, DATA_FILES } from "@masp/shared"
import type { Repository } from "../db/repository.js"

// LLD 16 §7.11: `via: "port"` marks an Agent identity that came from its Port's own key.
export type Identity = { kind: "human"; principalID: string } | { kind: "agent"; principalID: string; agentID: string; sessionID: string; via?: "port" } | { kind: "adapter"; platform: Platform }
export class AuthError extends Error {
  constructor(readonly code = "AUTHENTICATION_REQUIRED", readonly status = 401) { super(code) }
}
type Channel = "cookie" | "bearer"
export const AGENT_TOKEN_MS = 2 * 60_000
export const LOGIN_LINK_MS = 60_000
// The owner's browser stays signed in for 400 days (the longest a browser keeps a cookie): signing in is a one-time
// step per browser, not a daily one. Replacing owner.key signs every browser out.
export const OWNER_SESSION_MS = 400 * 24 * 60 * 60_000
const LOGIN_LINKS_MAX = 20
const equal = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class AuthService {
  // One-time dashboard sign-in codes (`masp-adapter dashboard`), by digest, with their expiry. In memory only: a restart
  // drops them, and a code is consumed by its first use, valid or not.
  private readonly links = new Map<string, number>()
  constructor(private readonly repo: Repository, private readonly ownerKey: string, private readonly adapterKeys: Record<Platform, string>, private readonly now = Date.now, private readonly trustProxy = false) {}

  static load(repo: Repository, dataDir: string, trustProxy = false): AuthService {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const key = (name: string) => {
      const path = join(dataDir, name)
      try { return readFileSync(path, "utf8").trim() } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e }
      const value = randomBytes(32).toString("base64url")
      try { writeFileSync(path, value, { mode: 0o600, flag: "wx" }); return value }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; return readFileSync(path, "utf8").trim() }
    }
    return new AuthService(repo, key(DATA_FILES.ownerKey), Object.fromEntries(PLATFORMS.map(p => [p, key(`adapter-${p}.key`)])) as Record<Platform, string>, Date.now, trustProxy)
  }
  // A signed token is valid in one channel only: the owner's browser cookie or an Agent's bearer call credential.
  // The channel is part of what is signed, so neither can stand in for the other.
  private sign(channel: Channel, payload: string): string {
    return createHmac("sha256", this.ownerKey).update(channel + "." + payload).digest("base64url")
  }
  private token(channel: Channel, data: object): string {
    const payload = Buffer.from(JSON.stringify(data)).toString("base64url")
    return payload + "." + this.sign(channel, payload)
  }
  private decode(token: string, channel: Channel): Identity | undefined {
    const [payload, sig] = token.split(".")
    if (!payload || !sig || !equal(sig, this.sign(channel, payload))) return
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as Identity & { exp: number }
      if (data.exp <= this.now()) return
      if (channel === "cookie" && data.kind === "human" && data.principalID === LOCAL_PRINCIPAL_ID) return data
      if (channel === "bearer" && data.kind === "agent") {
        const row = this.repo.getAgent(data.agentID)
        if (row?.host_session_id === data.sessionID && row.principal_id === data.principalID) return data
      }
    } catch { return }
  }
  private portOf: ((bearer: string) => Extract<Identity, { kind: "agent" }> | undefined) | undefined
  usePort(identify: NonNullable<AuthService["portOf"]>): void { this.portOf = identify }
  // The Port whose key opened this request, when one did.
  port(req: Request): Extract<Identity, { kind: "agent" }> | undefined {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "")
    return bearer ? this.portOf?.(bearer) : undefined
  }
  identify(req: Request): Identity | undefined {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "")
    if (bearer) {
      const port = this.portOf?.(bearer)
      if (port) return port
      if (equal(bearer, this.ownerKey)) return { kind: "human", principalID: LOCAL_PRINCIPAL_ID }
      for (const platform of PLATFORMS) if (equal(bearer, this.adapterKeys[platform])) {
        const id = req.headers.get("x-masp-agent")
        if (!id) return { kind: "adapter", platform }
        const row = this.repo.getAgent(id)
        if (row?.platform !== platform) throw new AuthError("FORBIDDEN", 403)
        return { kind: "agent", principalID: row.principal_id, agentID: row.id, sessionID: row.host_session_id }
      }
      const decoded = this.decode(bearer, "bearer")
      if (decoded) return decoded
    }
    const cookie = req.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith("masp_owner="))?.slice(11)
    return cookie ? this.decode(cookie, "cookie") : undefined
  }
  // The origin the browser addressed: the Host it sent and, behind a TLS proxy the operator declared (MASP_ALLOW_REMOTE), the forwarded scheme.
  expectedOrigin(req: Request): string {
    const url = new URL(req.url)
    const forwarded = this.trustProxy ? req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() : undefined
    return `${forwarded === "https" || url.protocol === "https:" ? "https" : "http"}://${(req.headers.get("host") ?? url.host).toLowerCase()}`
  }
  sameOrigin(req: Request): boolean {
    const origin = req.headers.get("origin")
    if (!origin) return false
    try { const parsed = new URL(origin); return /^https?:$/.test(parsed.protocol) && parsed.origin === this.expectedOrigin(req) } catch { return false }
  }
  human(req: Request): Extract<Identity, { kind: "human" }> {
    const identity = this.identify(req)
    if (identity?.kind !== "human") throw new AuthError("FORBIDDEN", 403)
    if (req.method !== "GET" && !this.sameOrigin(req)) throw new AuthError("SAME_ORIGIN_REQUIRED", 403)
    return identity
  }
  agent(req: Request, id?: string): Extract<Identity, { kind: "agent" }> {
    const identity = this.identify(req)
    if (identity?.kind !== "agent") throw new AuthError()
    if (id && identity.agentID !== id) throw new AuthError("FORBIDDEN", 403)
    return identity
  }
  adapterDecision(req: Request): Extract<Identity, { kind: "agent" }> {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "") ?? ""
    if (!equal(bearer, this.adapterKeys.opencode)) throw new AuthError("FORBIDDEN", 403)
    return this.agent(req)
  }
  // LLD 14 §4.6: an Agent acting through its own host's adapter credential (the host's hooks), never a model-held call token.
  adapterAgent(req: Request): { actor: Extract<Identity, { kind: "agent" }>; platform: Platform } {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "") ?? ""
    const platform = PLATFORMS.find(p => equal(bearer, this.adapterKeys[p]))
    if (!platform || !req.headers.get("x-masp-agent")) throw new AuthError("FORBIDDEN", 403)
    return { actor: this.agent(req), platform }
  }
  mcp(input: { agent_id?: string | undefined; agent_token?: string | undefined }, port?: Extract<Identity, { kind: "agent" }>): Extract<Identity, { kind: "agent" }> {
    // LLD 16: a Port's transport is bound to its thread by the Port key; no call token is needed or accepted in its place.
    if (port) return port
    // MCP session IDs route elicitation responses; they do not authenticate an Agent. Bind every
    // call with the short-lived credential injected by the trusted PreToolUse hook.
    const identity = input.agent_token ? this.decode(input.agent_token, "bearer") : undefined
    if (identity?.kind !== "agent") throw new AuthError()
    if (input.agent_id && input.agent_id !== identity.agentID) throw new AuthError("FORBIDDEN", 403)
    return identity
  }
  // The platform whose trusted adapter relay opened this MCP transport, from its adapter credential. A transport
  // without that credential can call tools with a call token but its elicitation answers are never decisions.
  mcpTransport(req: Request): Platform | undefined {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "") ?? ""
    return bearer ? PLATFORMS.find(platform => equal(bearer, this.adapterKeys[platform])) : undefined
  }
  mcpDecisionSource(actor: Extract<Identity, { kind: "agent" }>, transport: Platform | undefined): "claude-code.elicitation" | "codex.elicitation" {
    const platform = this.repo.getAgent(actor.agentID)?.platform
    if (!transport || transport !== platform) throw new AuthError("FORBIDDEN", 403)
    if (platform === "codex") return "codex.elicitation"
    if (platform === "claude-code") return "claude-code.elicitation"
    throw new AuthError("FORBIDDEN", 403)
  }
  issueAgent(req: Request, agentID: string): string {
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /i, "") ?? ""
    if (!PLATFORMS.some(platform => equal(bearer, this.adapterKeys[platform]))) throw new AuthError("FORBIDDEN", 403)
    const identity = this.agent(req, agentID)
    // A call credential only has to outlive the hook-to-tool hop; a copy left in a transcript expires with it.
    return this.token("bearer", { ...identity, exp: this.now() + AGENT_TOKEN_MS })
  }
  login(key: string): string {
    if (!equal(key, this.ownerKey)) throw new AuthError()
    return this.token("cookie", { kind: "human", principalID: LOCAL_PRINCIPAL_ID, exp: this.now() + OWNER_SESSION_MS })
  }
  // The owner, already authenticated by the caller, asks for a code a browser can trade once for the owner cookie.
  loginLink(): { code: string; expires_at: number } {
    const now = this.now()
    for (const [id, exp] of this.links) if (exp <= now) this.links.delete(id)
    if (this.links.size >= LOGIN_LINKS_MAX) throw new AuthError("RATE_LIMITED", 429)
    const code = randomBytes(32).toString("base64url")
    const expires_at = now + LOGIN_LINK_MS
    this.links.set(this.digest("link." + code), expires_at)
    return { code, expires_at }
  }
  redeemLink(code: string): string {
    const id = this.digest("link." + code)
    const exp = this.links.get(id)
    this.links.delete(id)
    if (exp === undefined || exp <= this.now()) throw new AuthError()
    return this.login(this.ownerKey)
  }
  digest(value: string): string { return createHmac("sha256", this.ownerKey).update(value).digest("hex") }
}
