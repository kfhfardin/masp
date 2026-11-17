import { expect, it } from "vitest"
import { approvalsFixture } from "./approval-fixture.js"

it("trades a one-time sign-in code for the owner cookie once, within a minute, and never for an Agent", () => {
  const f = approvalsFixture()
  try {
    const owner = (cookie: string) => new Request("http://localhost", { headers: { cookie: "masp_owner=" + cookie } })
    const { code, expires_at } = f.auth.loginLink()
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(expires_at).toBe(1_900_000_000_000 + 60_000)
    expect(f.auth.identify(owner(f.auth.redeemLink(code)))).toMatchObject({ kind: "human" })
    expect(() => f.auth.redeemLink(code)).toThrow("AUTHENTICATION_REQUIRED")               // once only
    expect(() => f.auth.redeemLink("x".repeat(43))).toThrow("AUTHENTICATION_REQUIRED")     // never issued

    const late = f.auth.loginLink().code
    f.advance(60_000)
    expect(() => f.auth.redeemLink(late)).toThrow("AUTHENTICATION_REQUIRED")               // expired

    // A wrong guess spends nothing but itself; a burst of unused codes is capped until they expire.
    for (let i = 0; i < 20; i++) f.auth.loginLink()
    expect(() => f.auth.loginLink()).toThrow("RATE_LIMITED")
    f.advance(60_000)
    expect(f.auth.loginLink().code).toBeTruthy()

    // The cookie it gives is the owner's only: not an Agent bearer credential. It keeps the browser signed in for 400 days.
    const cookie = f.auth.redeemLink(f.auth.loginLink().code)
    expect(f.auth.identify(new Request("http://localhost", { headers: { authorization: "Bearer " + cookie } }))).toBeUndefined()
    f.advance(399 * 24 * 60 * 60_000)
    expect(f.auth.identify(owner(cookie))).toMatchObject({ kind: "human" })
    f.advance(2 * 24 * 60 * 60_000)
    expect(f.auth.identify(owner(cookie))).toBeUndefined()
  } finally { f.repo.close() }
})
