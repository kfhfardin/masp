import { describe, expect, it } from "vitest"
import { RegisterRequest } from "@masp/shared"
import { handleFor } from "@masp/adapter-core"
import { RegistrationBuilder } from "../src/builder.js"
import type { SessionInfo } from "../src/types.js"

const thread: SessionInfo = {
  id: "ses_parent",
  projectID: "prj_1",
  model: { providerID: "anthropic", id: "claude", variant: "high" },
  title: "Fix login",
  time: { created: 1000.7, updated: 2000 },
  location: { directory: "C:/src/app" },
}

describe("RegistrationBuilder.build", () => {
  const builder = new RegistrationBuilder("2.3.1")

  it("maps a thread to a valid request with the given origin and no parent", () => {
    const req = builder.build(thread, "live")
    expect(RegisterRequest.safeParse(req).success).toBe(true)
    expect(req).toMatchObject({
      platform: "opencode",
      host_session_id: "ses_parent",
      handle: handleFor("opencode", "ses_parent"),
      title: "Fix login",
      directory: "C:/src/app",
      project_id: "prj_1",
      model: { providerID: "anthropic", id: "claude" },
      host_version: "2.3.1",
      host_created_at: 1000,
      host_updated_at: 2000,
      origin: "live",
      idempotency_key: "ses_parent",
    })
    expect(req.host_parent_session_id).toBeUndefined()
    expect(req.handle).toMatch(/^@opencode-[0-9a-f]{4}$/)
  })

  it("maps a child session with host_parent_session_id and tolerates missing optional fields", () => {
    const child: SessionInfo = { id: "ses_child", parentID: "ses_parent", projectID: "prj_1", time: { created: 5, updated: 5 }, location: { directory: "C:/src/app" } }
    const req = builder.build(child, "backfill")
    expect(RegisterRequest.safeParse(req).success).toBe(true)
    expect(req.host_parent_session_id).toBe("ses_parent")
    expect(req.origin).toBe("backfill")
    expect(req.title).toBeUndefined()
    expect(req.model).toBeUndefined()
  })
})
