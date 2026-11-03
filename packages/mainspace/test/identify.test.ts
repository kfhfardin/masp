import { expect, it } from "vitest"
import { approvalsFixture } from "./approval-fixture.js"
import { AuthService } from "../src/services/auth.js"

it("binds transport credentials to the correct platform and session, never to human approval authority", () => {
  const f = approvalsFixture()
  try {
    const request = new Request("http://localhost/v1/auth/session", { headers: { authorization: "Bearer oc-secret", "x-masp-agent": f.a } })
    expect(f.auth.agent(request)).toMatchObject({ agentID: f.a })
    expect(() => f.auth.agent(request, f.b)).toThrow("FORBIDDEN")
    const token = f.auth.issueAgent(request, f.a)
    const model = new Request("http://localhost", { headers: { authorization: "Bearer " + token } })
    expect(f.auth.agent(model).agentID).toBe(f.a)
    expect(() => f.auth.adapterDecision(model)).toThrow("FORBIDDEN")
    expect(() => f.auth.human(model)).toThrow("FORBIDDEN")
    expect(() => f.auth.mcp({ agent_id: f.b, agent_token: token })).toThrow("FORBIDDEN")
    expect(() => f.auth.issueAgent(model, f.a)).toThrow("FORBIDDEN")
    expect(() => f.auth.agent(new Request("http://localhost?agent_id=" + f.a))).toThrow()
    expect(() => f.auth.agent(new Request("http://localhost", { headers: { authorization: "Bearer cc-secret", "x-masp-agent": f.a } }))).toThrow("FORBIDDEN")
    const human = new Request("http://localhost", { headers: { cookie: "masp_owner=" + f.auth.login("owner-secret") } })
    expect(() => f.auth.adapterDecision(human)).toThrow("FORBIDDEN")
    // A token is valid in its own channel only: the owner cookie is not a bearer credential and an Agent token is not a cookie.
    const cookieToken = f.auth.login("owner-secret")
    expect(f.auth.identify(human)).toMatchObject({ kind: "human" })
    expect(f.auth.identify(new Request("http://localhost", { headers: { authorization: "Bearer " + cookieToken, origin: "http://localhost" } }))).toBeUndefined()
    expect(f.auth.identify(new Request("http://localhost", { headers: { cookie: "masp_owner=" + token } }))).toBeUndefined()
    expect(f.auth.identify(model)).toMatchObject({ kind: "agent", agentID: f.a })
    expect(() => f.auth.mcp({ agent_token: cookieToken })).toThrow()
    // Owner actions need the Origin the browser addressed, scheme included; a forwarded scheme counts only behind a declared proxy.
    const owner = (origin: string, extra: Record<string, string> = {}) => new Request("http://localhost/v1/agents/x/dispatches", { method: "POST", headers: { host: "localhost", cookie: "masp_owner=" + cookieToken, origin, ...extra } })
    const proxied = new AuthService(f.repo, "owner-secret", { opencode: "oc-secret", "claude-code": "cc-secret", codex: "cx-secret" }, Date.now, true)
    expect(f.auth.human(owner("http://localhost")).kind).toBe("human")
    expect(() => f.auth.human(owner("https://localhost"))).toThrow("SAME_ORIGIN_REQUIRED")
    expect(() => f.auth.human(owner("https://localhost", { "x-forwarded-proto": "https" }))).toThrow("SAME_ORIGIN_REQUIRED")
    expect(proxied.human(owner("https://localhost", { "x-forwarded-proto": "https" })).kind).toBe("human")
    expect(() => proxied.human(owner("http://localhost", { "x-forwarded-proto": "https" }))).toThrow("SAME_ORIGIN_REQUIRED")
    expect(() => proxied.human(owner("https://evil.example", { "x-forwarded-proto": "https" }))).toThrow("SAME_ORIGIN_REQUIRED")
    expect(() => f.auth.human(owner("not a url"))).toThrow("SAME_ORIGIN_REQUIRED")
    // Only a transport that presents a platform adapter credential can carry native decisions, and only for that platform's Agents.
    const relay = (key?: string) => new Request("http://localhost/mcp", key ? { headers: { authorization: "Bearer " + key } } : undefined)
    expect(f.auth.mcpTransport(relay("cc-secret"))).toBe("claude-code")
    expect(f.auth.mcpTransport(relay("cx-secret"))).toBe("codex")
    expect(f.auth.mcpTransport(relay())).toBeUndefined()
    expect(f.auth.mcpTransport(relay(token))).toBeUndefined()
    expect(f.auth.mcpTransport(relay("owner-secret"))).toBeUndefined()
    expect(() => f.auth.mcpDecisionSource(f.actor(f.a), undefined)).toThrow("FORBIDDEN")
    expect(() => f.auth.mcpDecisionSource(f.actor(f.a), "claude-code")).toThrow("FORBIDDEN")
    // A call token left in a transcript stops working within minutes.
    expect(f.auth.mcp({ agent_token: token }).agentID).toBe(f.a)
    f.advance(3 * 60_000)
    expect(() => f.auth.mcp({ agent_token: token })).toThrow()
  } finally { f.repo.close() }
})
