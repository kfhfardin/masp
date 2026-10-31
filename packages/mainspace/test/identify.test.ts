import { expect, it } from "vitest"
import { approvalsFixture } from "./approval-fixture.js"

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
  } finally { f.repo.close() }
})
