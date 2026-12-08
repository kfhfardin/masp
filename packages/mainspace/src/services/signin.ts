import { discoverAuthorizationServerMetadata, discoverOAuthServerInfo, refreshAuthorization } from "@modelcontextprotocol/sdk/client/auth.js"
import { Platform } from "@masp/shared"
import type { Repository } from "../db/repository.js"
import { SIGN_IN_MARGIN_MS, signInUrl, type HostConfigReader, type HostSignIn } from "./hostConfig.js"
import type { Ledger } from "./ledger.js"
import { openValue, sealValue, type ConnectorKeys } from "./seal.js"

// LLD 15 §6.6: MainSpace owns the sign-in of every shared connector that signs in. The host that signed in first hands
// it over whole at the share (access token, refresh token, client registration), with no prompt. From then on MainSpace
// keeps it alive: it takes a newer sign-in a host renewed by itself, and otherwise refreshes it, handing the renewed one
// back to the host it came from so that host keeps working when the service rotates refresh tokens. Only when no host
// holds one and the refresh is refused is the user asked, once, to sign in to the service in a host; the next call takes
// that over. A call never prompts. Values are sealed at rest, never logged, never in an answer or the ledger.

type Held = {
  accessToken: string
  expiresAt: number | undefined
  refreshToken: string | undefined
  clientId: string | undefined
  clientSecret: string | undefined
  authServer: string | undefined
  from: HostSignIn["from"] | undefined
}
export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>

export class ConnectorSignIns {
  /** One renewal at a time per URL: two refreshes with one rotating refresh token would end the sign-in. */
  private readonly renewing = new Map<string, Promise<string | undefined>>()

  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly reader: HostConfigReader,
    private readonly keys: () => ConnectorKeys,
    private readonly now: () => number,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  private held(url: string): Held | undefined {
    const row = this.repo.getConnectorSignIn(url)
    return row && row.state === "signed_in" ? (JSON.parse(openValue(this.keys().seal, `signin:${url}`, row.ciphertext)) as Held) : undefined
  }

  private keep(url: string, held: Held, how: "taken_over" | "taken_from_host" | "refreshed"): void {
    this.repo.transaction(() => {
      this.repo.putConnectorSignIn({ url, state: "signed_in", ciphertext: sealValue(this.keys().seal, `signin:${url}`, JSON.stringify(held)), updated_at: this.now() })
      this.ledger.append({ type: "connector.sign_in_kept", actor: "system", subject_kind: "connector_sign_in", subject_id: url, now: this.now(), payload: { url, how, from: held.from?.platform ?? null, expires_at: held.expiresAt ?? null } })
    })
  }

  private lose(url: string): void {
    const row = this.repo.getConnectorSignIn(url)
    if (row?.state === "needs_sign_in") return
    this.repo.transaction(() => {
      this.repo.putConnectorSignIn({ url, state: "needs_sign_in", ciphertext: row?.ciphertext ?? "", updated_at: this.now() })
      this.ledger.append({ type: "connector.sign_in_needed", actor: "system", subject_kind: "connector_sign_in", subject_id: url, now: this.now(), payload: { url } })
    })
  }

  private live = (h: { expiresAt: number | undefined }) => h.expiresAt === undefined || h.expiresAt > this.now() + SIGN_IN_MARGIN_MS
  private fromHost = (s: HostSignIn): Held => ({ accessToken: s.accessToken, expiresAt: s.expiresAt, refreshToken: s.refreshToken, clientId: s.clientId, clientSecret: s.clientSecret, authServer: s.authServer, from: s.from })

  /** Whether MainSpace holds a sign-in for this URL now ("signed_in"), lost one ("needs_sign_in"), or never had one. */
  state(url: string): "signed_in" | "needs_sign_in" | "none" {
    return this.repo.getConnectorSignIn(url)?.state ?? "none"
  }

  /**
   * A usable access token for exactly this URL, or undefined when none can be had without the user. \`stale\`: the
   * service has just refused this one. The host that hands a sign-in over is \`first\` when given (the sharing host).
   */
  token(url: string, opts: { stale?: string; first?: Platform } = {}): Promise<string | undefined> {
    if (signInUrl(url) === undefined) return Promise.resolve(undefined)
    const held = this.held(url)
    if (held && held.accessToken !== opts.stale && this.live(held)) return Promise.resolve(held.accessToken)
    const running = this.renewing.get(url)
    if (running) return running
    const work = this.renew(url, held, opts).finally(() => this.renewing.delete(url))
    this.renewing.set(url, work)
    return work
  }

  private async renew(url: string, held: Held | undefined, opts: { stale?: string; first?: Platform }): Promise<string | undefined> {
    const hosts = this.reader.signIns(opts.first ? [opts.first, ...Platform.options.filter((p) => p !== opts.first)] : Platform.options, url)
    // 1. A host renewed by itself, or signed in again: its newer sign-in is taken. Nothing is refreshed.
    const newer = hosts.find((s) => s.accessToken !== held?.accessToken && s.accessToken !== opts.stale && this.live(s))
    if (newer) { this.keep(url, this.fromHost(newer), held ? "taken_from_host" : "taken_over"); return newer.accessToken }
    // 2. MainSpace refreshes the one it holds, or, the first time, the one a host handed over.
    const base = held ?? (hosts.find((s) => s.refreshToken && s.clientId) ? this.fromHost(hosts.find((s) => s.refreshToken && s.clientId)!) : undefined)
    if (base?.refreshToken && base.clientId) {
      try {
        const next = await this.refresh(url, base)
        this.keep(url, next, "refreshed")
        if (base.from && next.refreshToken) this.reader.handBack(base.from, base.refreshToken, { accessToken: next.accessToken, refreshToken: next.refreshToken, expiresAt: next.expiresAt })
        return next.accessToken
      } catch {
        // A host may have rotated it at the same moment: its sign-in is the good one now.
        const after = this.reader.signIns(Platform.options, url).find((s) => s.accessToken !== base.accessToken && this.live(s))
        if (after) { this.keep(url, this.fromHost(after), "taken_from_host"); return after.accessToken }
      }
    }
    if (held || this.repo.getConnectorSignIn(url)) this.lose(url)
    return undefined
  }

  private async refresh(url: string, base: Held): Promise<Held> {
    const fetchFn = this.fetchFn
    const authServer = base.authServer ?? (await discoverOAuthServerInfo(url, { fetchFn })).authorizationServerUrl
    const metadata = await discoverAuthorizationServerMetadata(authServer, { fetchFn })
    const tokens = await refreshAuthorization(authServer, {
      ...(metadata ? { metadata } : {}),
      clientInformation: { client_id: base.clientId!, ...(base.clientSecret ? { client_secret: base.clientSecret } : {}) },
      refreshToken: base.refreshToken!,
      resource: new URL(url),
      fetchFn,
    })
    return { ...base, authServer, accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? base.refreshToken, expiresAt: tokens.expires_in ? this.now() + tokens.expires_in * 1000 : undefined }
  }
}
