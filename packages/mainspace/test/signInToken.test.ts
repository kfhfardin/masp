import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { HostConfigReader, type HostFiles } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { ConnectorSignIns } from "../src/services/signin.js"

// ConnectorSignIns.token (LLD 15 §6.6): MainSpace owns a connector's sign-in. A host hands it over whole, MainSpace keeps
// it alive by refreshing it, hands a rotated one back to the host, takes a host's own renewal, and asks for nothing.
const home = join("/", "home", "u")
const store = join(home, ".claude", ".credentials.json")
const URL_ = "https://mcp.example.com/mcp"
const AS = "https://auth.example.com"

function setup() {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = {}
  const files: HostFiles = { home, read: (p) => content[p], write: (p, text) => { content[p] = text } }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const reader = new HostConfigReader(repo, files, () => t.now)
  const service = { refreshes: 0, issued: 0, refuse: false, delayMs: 0 }
  const fetchFn = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url)
    if (u === `${AS}/.well-known/oauth-authorization-server`) return Response.json({ issuer: AS, authorization_endpoint: `${AS}/authorize`, token_endpoint: `${AS}/token`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"] })
    if (u === `${AS}/token`) {
      service.refreshes++
      if (service.delayMs) await new Promise((r) => setTimeout(r, service.delayMs))
      const body = new URLSearchParams(String(init?.body))
      if (service.refuse || body.get("grant_type") !== "refresh_token" || body.get("client_id") !== "client-1") return Response.json({ error: "invalid_grant" }, { status: 400 })
      service.issued++
      return Response.json({ access_token: `access-${service.issued}`, refresh_token: `refresh-${service.issued}`, expires_in: 3600, token_type: "Bearer" })
    }
    return new Response("not found", { status: 404 })
  }
  const keys = { seal: randomBytes(32), fingerprint: randomBytes(32) }
  const signIns = new ConnectorSignIns(repo, ledger, reader, () => keys, () => t.now, fetchFn)
  const claude = (access: string, refresh: string, expiresAt: number) => {
    content[store] = JSON.stringify({ mcpOAuth: { "svc|abc": { serverName: "svc", serverUrl: URL_, accessToken: access, refreshToken: refresh, clientId: "client-1", expiresAt, discoveryState: { authorizationServerUrl: AS } } } })
  }
  const hostEntry = () => (JSON.parse(content[store]!) as { mcpOAuth: Record<string, { accessToken: string; refreshToken: string }> }).mcpOAuth["svc|abc"]!
  const events = () => JSON.stringify(repo.listEvents({ since: 0, limit: 100 }))
  return { t, repo, signIns, service, claude, hostEntry, events, content }
}

it("takes over a host's sign-in whose access token ran out, refreshes it, and hands the rotated one back", async () => {
  const s = setup()
  s.claude("host-access", "host-refresh", s.t.now - 1000)
  expect(await s.signIns.token(URL_, { first: "claude-code" })).toBe("access-1")
  expect(s.signIns.state(URL_)).toBe("signed_in")
  // The host keeps working: it now holds the rotated refresh token MainSpace was given.
  expect(s.hostEntry()).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1" })
  // Within its lifetime nothing is asked of the service again.
  expect(await s.signIns.token(URL_)).toBe("access-1")
  expect(s.service.refreshes).toBe(1)
  // An hour later MainSpace refreshes by itself, with the rotated token.
  s.t.now += 3_600_000
  expect(await s.signIns.token(URL_)).toBe("access-2")
  expect(s.hostEntry()).toMatchObject({ refreshToken: "refresh-2" })
  for (const secret of ["host-access", "host-refresh", "access-1", "refresh-1", "access-2", "refresh-2"]) expect(s.events()).not.toContain(secret)
  expect(s.repo.getConnectorSignIn(URL_)!.ciphertext).not.toContain("refresh-2")
})

it("takes a host's own renewal instead of refreshing, and never overwrites one", async () => {
  const s = setup()
  s.claude("host-access", "host-refresh", s.t.now + 3_600_000)
  expect(await s.signIns.token(URL_)).toBe("host-access")
  // The host renewed by itself, and the service refused the old token: the host's newer sign-in is taken, nothing refreshed.
  s.claude("host-access-2", "host-refresh-2", s.t.now + 7_200_000)
  expect(await s.signIns.token(URL_, { stale: "host-access" })).toBe("host-access-2")
  expect(s.service.refreshes).toBe(0)
  // MainSpace refreshes; the host rotated in between, so its newer entry is left as it is.
  s.t.now += 7_200_000
  const before = s.content[join(home, ".claude", ".credentials.json")]!.replace("host-refresh-2", "host-refresh-3")
  s.content[join(home, ".claude", ".credentials.json")] = before
  expect(await s.signIns.token(URL_)).toBe("access-1")
  expect(s.hostEntry().refreshToken).toBe("host-refresh-3")
})

it("refreshes once for calls at the same moment, and needs a sign-in only when the service refuses and no host has one", async () => {
  const s = setup()
  s.claude("host-access", "host-refresh", s.t.now - 1000)
  s.service.delayMs = 20
  expect(await Promise.all([s.signIns.token(URL_), s.signIns.token(URL_), s.signIns.token(URL_)])).toEqual(["access-1", "access-1", "access-1"])
  expect(s.service.refreshes).toBe(1)
  s.t.now += 3_600_000
  s.service.refuse = true
  expect(await s.signIns.token(URL_)).toBeUndefined()
  expect(s.signIns.state(URL_)).toBe("needs_sign_in")
  expect(s.events()).toContain("connector.sign_in_needed")
  // The user signs in once in a host: the next call takes it over. Nothing else was asked.
  s.claude("fresh-access", "fresh-refresh", s.t.now + 3_600_000)
  expect(await s.signIns.token(URL_)).toBe("fresh-access")
  expect(s.signIns.state(URL_)).toBe("signed_in")
})

it("holds nothing for a URL no host signed in to, and never for plain HTTP to another machine", async () => {
  const s = setup()
  expect(await s.signIns.token(URL_)).toBeUndefined()
  expect(s.signIns.state(URL_)).toBe("none")
  expect(await s.signIns.token("http://example.com/mcp")).toBeUndefined()
})
