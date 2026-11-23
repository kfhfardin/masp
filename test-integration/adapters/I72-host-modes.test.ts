import { expect, it } from "vitest"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import Database from "better-sqlite3"
import { TYPED_CONFIRMATION_NOTE } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"

// LLD 14 §4.6 (owner Q14 to Q16): when MASP's form cannot reach the human, nothing is joined or revealed, a one-time code is
// issued, the code reaches the human only, and the human's typed `masp allow|deny <code>` in the thread decides, on every host.
for (const h of harnesses) it.skipIf(!h.available())(`I72 [${h.platform}]: no host mode joins or reveals on its own; the typed confirmation decides once`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") }), base = server.baseUrl
  try {
    await rig.install(base)
    const a = await rig.openSession("I72 owner"), b = await rig.openSession("I72 joiner"), c = await rig.openSession("I72 other")
    const rows = async () => (await (await fetch(base + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 3, 20000, "I72 registrations")
    const id = async (s: { id: string }) => (await rows()).find(r => r.host_session_id === s.id)!.agent_id
    const [aID, bID, cID] = [await id(a), await id(b), await id(c)]
    // The host's adapter credential for one of its Agents, as its hooks use it; and the same credential with no Agent.
    const as = (agent?: string) => { const headers = authHeaders(base, agent ?? aID, h.platform); if (!agent) delete headers["x-masp-agent"]; return headers }
    const call = async (path: string, agent: string, body?: Record<string, unknown>) => {
      const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: as(agent), ...(body ? { body: JSON.stringify({ ...body, agent_id: agent }) } : {}) })
      return { status: r.status, body: await r.json() as Record<string, unknown> }
    }
    const room = String((await call("/v1/subspaces", aID, { purpose: "I72 typed confirmation", members: [bID, cID] })).body.subspace_id)
    const member = async (agent: string) => (await fetch(`${base}/v1/subspaces/${room}`, { headers: authHeaders(base) }).then(r => r.json()) as { members: { id: string; ended_at: number | null }[] }).members.some(m => m.id === agent && m.ended_at === null)

    // A join whose form did not reach the human stays pending.
    const joining = await call(`/v1/subspaces/${room}/invitations/answer`, bID, { answer: "accept" })
    expect(joining.status).toBe(202)
    const approval = String(joining.body.approval_id)
    // The three routes: issuing needs the Agent's own host credential (the owner and another Agent are refused).
    expect((await fetch(`${base}/v1/approvals/${approval}/code`, { method: "POST", headers: authHeaders(base), body: "{}" })).status).toBe(403)
    expect((await call(`/v1/approvals/${approval}/code`, cID, {})).status).toBe(403)
    const issued = await call(`/v1/approvals/${approval}/code`, bID, {})
    const code = String(issued.body.code)
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}$/)
    expect(String(issued.body.prompt)).toContain("I72 typed confirmation")
    // The local notice's list: that platform's adapter credential only, each code once.
    expect((await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: authHeaders(base) })).status).toBe(403)
    expect((await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: as(bID) })).status).toBe(403)
    const other = h.platform === "codex" ? "opencode" : "codex"
    expect((await fetch(`${base}/v1/approvals/codes?platform=${other}`, { headers: as() })).status).toBe(403)
    const listed = await (await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: as() })).json() as { codes: { agent_id: string; code: string }[] }
    expect(listed.codes).toEqual([expect.objectContaining({ agent_id: bID, code })])
    expect(((await (await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: as() })).json()) as { codes: unknown[] }).codes).toEqual([])
    // Taking a code needs the host credential too: a plain request with the Agent's call token is refused.
    const token = (await (await fetch(base + "/v1/auth/session", { method: "POST", headers: as(bID), body: JSON.stringify({ agent_id: bID }) })).json() as { agent_token: string }).agent_token
    expect((await fetch(base + "/v1/approvals/typed", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: JSON.stringify({ code, decision: "allow" }) })).status).toBe(403)

    // The human types in the thread. Another session's code, a wrong code and a near miss decide nothing.
    await rig.prompt(c, `masp allow ${code}`)
    await rig.prompt(b, "masp allow ZZZZ")
    await rig.prompt(b, `please masp allow ${code}`)
    expect(await member(bID)).toBe(false)
    const seen = await rig.prompt(b, `masp allow ${code}`)
    await waitFor(async () => member(bID), 15000, "typed join")
    const db = new Database(join(server.dataDir, "masp.db"), { readonly: true })
    try { expect(db.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(room, bID)).toEqual({ basis: "typed" }) } finally { db.close() }
    // The code never reaches a model: Claude Code and Codex block the line; OpenCode replaces it with its outcome.
    expect(seen ?? "").not.toContain(code)
    for (const s of [a, b, c]) expect((await rig.modelInputs(s)).join("\n"), s.id).not.toContain(code)

    // A secret, refused by typing: nothing is shared; a used code does not decide a new proposal.
    const put = await call(`/v1/subspaces/${room}/secrets`, aID, { name: "i72", value: "I72-synthetic-secret", for: bID })
    expect(put.status).toBe(202)
    const refusal = String((await call(`/v1/approvals/${put.body.approval_id}/code`, aID, {})).body.code)
    await rig.prompt(a, `masp allow ${code}`)
    await rig.prompt(a, `masp deny ${refusal}`)
    await waitFor(async () => (await call(`/v1/approvals/${put.body.approval_id}`, aID)).body.status === "denied", 15000, "typed refusal")
    expect(JSON.stringify(await call(`/v1/subspaces/${room}`, bID))).not.toContain("i72")

    // Host modes that answer or block the form by themselves.
    if (h.platform === "claude-code") {
      // dontAsk refuses a tool that requires the user before MASP's form: the hook prepares the proposal, shows the code to
      // the user only (systemMessage), and tells the model only that the confirmation waits.
      const hook = (rig as unknown as { hook(p: Record<string, unknown>): string }).hook.bind(rig)
      const out = JSON.parse(hook({ session_id: c.id, cwd: c.directory, hook_event_name: "PreToolUse", tool_name: "mcp__masp__masp_subspace_accept", tool_input: { subspace_id: room }, permission_mode: "dontAsk" }).trim().split("\n").at(-1)!) as { systemMessage?: string; hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
      expect(out.hookSpecificOutput.permissionDecision).toBe("deny")
      expect(out.hookSpecificOutput.permissionDecisionReason).toContain(TYPED_CONFIRMATION_NOTE)
      const shown = /masp allow ([2-9A-HJKMNP-Z]{4})/.exec(out.systemMessage ?? "")?.[1]
      expect(shown).toBeDefined()
      expect(out.hookSpecificOutput.permissionDecisionReason).not.toContain(shown!)
      expect(await member(cID)).toBe(false)
      await rig.prompt(c, `masp allow ${shown}`)
      await waitFor(async () => member(cID), 15000, "typed join after dontAsk")
    }
    if (h.platform === "codex") {
      // Under the `never` policy Codex answers MASP's form itself, at once: never a refusal, a code instead.
      const native = (rig as unknown as { host: { call(m: string, p: unknown): Promise<Record<string, unknown>>; messages: Record<string, unknown>[] }; native(s: unknown): string })
      const thread = native.native(c)
      const marker = "MASP_FIXTURE_" + randomUUID()
      ;(native.host as unknown as { calls: Map<string, unknown> }).calls.set(marker, { name: "masp_subspace_accept", args: { subspace_id: room }, sent: false })
      await native.host.call("thread/resume", { threadId: thread })
      await native.host.call("turn/start", { threadId: thread, approvalPolicy: "never", input: [{ type: "text", text: marker, text_elements: [] }] })
      let result: Record<string, unknown> | undefined
      await waitFor(async () => {
        const item = (native.host.messages.find(m => m.method === "item/completed" && ((m.params as Record<string, unknown>).item as Record<string, unknown>)?.id === marker)?.params as Record<string, unknown>)?.item as { result?: { content?: { text?: string }[] } } | undefined
        if (item) result = JSON.parse(item.result?.content?.find(x => x.text)?.text ?? "{}") as Record<string, unknown>
        return Boolean(item)
      }, 30000, "Codex never-policy join")
      expect(result).toMatchObject({ status: "approval_required", confirmation: "not_answered", typed_confirmation: TYPED_CONFIRMATION_NOTE })
      expect(await member(cID)).toBe(false)
      const shown = (await (await fetch(`${base}/v1/approvals/codes?platform=codex`, { headers: as() })).json() as { codes: { agent_id: string; code: string }[] }).codes.find(x => x.agent_id === cID)!.code
      expect(JSON.stringify(result)).not.toContain(shown)
      await rig.prompt(c, `masp allow ${shown}`)
      await waitFor(async () => member(cID), 15000, "typed join after never")
    }
  } finally { await server.stop(); await rig.close() }
}, 180000)
