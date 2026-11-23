import { expect, it } from "vitest"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import Database from "better-sqlite3"
import { TYPED_CONFIRMATION_NOTE } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"

// LLD 14 §4.6 (owner Q14 to Q16): when MASP's secret form cannot reach the human, nothing is shared or revealed, a one-time
// code is issued, the code reaches the human only, and the human's typed `masp allow|deny <code>` in the thread decides, on
// every host. LLD 14 §4.8: joining needs no confirmation, so no host mode turns a join into a prompt or a code.
for (const h of harnesses) it.skipIf(!h.available())(`I72 [${h.platform}]: every host mode joins at once with no code; no mode shares a secret on its own; the typed confirmation decides once`, async () => {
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
    const codes = async () => (await (await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: as() })).json() as { codes: { agent_id: string; code: string }[] }).codes
    const room = String((await call("/v1/subspaces", aID, { purpose: "I72 typed confirmation", members: [bID, cID] })).body.subspace_id)
    const member = async (agent: string) => (await fetch(`${base}/v1/subspaces/${room}`, { headers: authHeaders(base) }).then(r => r.json()) as { members: { id: string; ended_at: number | null }[] }).members.some(m => m.id === agent && m.ended_at === null)
    const db = <T>(read: (d: Database.Database) => T): T => { const d = new Database(join(server.dataDir, "masp.db"), { readonly: true }); try { return read(d) } finally { d.close() } }
    const secretStored = (name: string) => db(d => (d.prepare("SELECT count(*) n FROM subspace_secret WHERE subspace_id = ? AND name = ?").get(room, name) as { n: number }).n > 0)
    // Codex only: one fixture tool call in a real turn under the given approval policy, and its result.
    const codexTurn = async (thread: string, name: string, args: Record<string, unknown>, approvalPolicy: string, turn: Record<string, unknown> = {}) => {
      const native = rig as unknown as { host: { call(m: string, p: unknown): Promise<Record<string, unknown>>; messages: Record<string, unknown>[]; calls: Map<string, unknown> } }
      const marker = "MASP_FIXTURE_" + randomUUID()
      native.host.calls.set(marker, { name, args, sent: false })
      await native.host.call("thread/resume", { threadId: thread })
      await native.host.call("turn/start", { threadId: thread, approvalPolicy, ...turn, input: [{ type: "text", text: marker, text_elements: [] }] })
      let result: Record<string, unknown> = {}
      await waitFor(async () => {
        const item = (native.host.messages.find(m => m.method === "item/completed" && ((m.params as Record<string, unknown>).item as Record<string, unknown>)?.id === marker)?.params as Record<string, unknown>)?.item as { result?: { content?: { text?: string }[] } } | undefined
        if (item) result = JSON.parse(item.result?.content?.find(x => x.text)?.text ?? "{}") as Record<string, unknown>
        return Boolean(item)
      }, 30000, `Codex ${approvalPolicy}-policy ${name}`)
      return result
    }
    const codexThread = (s: unknown) => (rig as unknown as { native(s: unknown): string }).native(s)
    const hook = h.platform === "claude-code" ? (rig as unknown as { hook(p: Record<string, unknown>): string }).hook.bind(rig) : undefined
    type HookOut = { systemMessage?: string; hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> } }
    const dontAsk = (tool: string, input: Record<string, unknown>) => JSON.parse(hook!({ session_id: c.id, cwd: c.directory, hook_event_name: "PreToolUse", tool_name: "mcp__masp__" + tool, tool_input: input, permission_mode: "dontAsk" }).trim().split("\n").at(-1)!) as HookOut

    // LLD 14 §4.8: joining runs at once with consent basis `standing`; no approval and no code.
    const joining = await call(`/v1/subspaces/${room}/invitations/answer`, bID, { answer: "accept" })
    expect(joining.status).toBe(200)
    expect(joining.body).toMatchObject({ relation: "member" })
    expect(joining.body).not.toHaveProperty("approval_id")
    expect(await member(bID)).toBe(true)
    expect(db(d => d.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(room, bID))).toEqual({ basis: "standing" })
    // The modes that block or answer a form by themselves leave a join alone too.
    if (h.platform === "claude-code") {
      const out = dontAsk("masp_subspace_accept", { subspace_id: room })
      expect(out.hookSpecificOutput.permissionDecision).toBe("allow")
      expect(out.hookSpecificOutput.updatedInput).toHaveProperty("agent_token")
      expect(out.systemMessage).toBeUndefined()
      expect(await rig.callTool(c, "masp_subspace_accept", { subspace_id: room })).toMatchObject({ relation: "member" })
    } else if (h.platform === "codex") {
      const joined = await codexTurn(codexThread(c), "masp_subspace_accept", { subspace_id: room }, "never")
      expect(joined).toMatchObject({ subspace_id: room, relation: "member" })
      expect(joined).not.toHaveProperty("typed_confirmation")
    } else {
      expect(await rig.callTool(c, "masp_subspace_accept", { subspace_id: room })).toMatchObject({ relation: "member" })
    }
    expect(await member(cID)).toBe(true)
    expect(await codes()).toEqual([])

    // A secret whose form did not reach the human stays pending.
    const put = await call(`/v1/subspaces/${room}/secrets`, aID, { name: "i72", value: "I72-synthetic-secret", for: bID })
    expect(put.status).toBe(202)
    const approval = String(put.body.approval_id)
    // The three routes: issuing needs the proposing Agent's own host credential (the owner and another Agent are refused).
    expect((await fetch(`${base}/v1/approvals/${approval}/code`, { method: "POST", headers: authHeaders(base), body: "{}" })).status).toBe(403)
    expect((await call(`/v1/approvals/${approval}/code`, cID, {})).status).toBe(403)
    const issued = await call(`/v1/approvals/${approval}/code`, aID, {})
    const code = String(issued.body.code)
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}$/)
    expect(String(issued.body.prompt)).toContain('share the secret "i72"')
    expect(String(issued.body.prompt)).not.toContain("I72-synthetic-secret")
    // The local notice's list: that platform's adapter credential only, each code once.
    expect((await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: authHeaders(base) })).status).toBe(403)
    expect((await fetch(`${base}/v1/approvals/codes?platform=${h.platform}`, { headers: as(aID) })).status).toBe(403)
    const other = h.platform === "codex" ? "opencode" : "codex"
    expect((await fetch(`${base}/v1/approvals/codes?platform=${other}`, { headers: as() })).status).toBe(403)
    expect(await codes()).toEqual([expect.objectContaining({ agent_id: aID, code })])
    expect(await codes()).toEqual([])
    // Taking a code needs the host credential too: a plain request with the Agent's call token is refused.
    const token = (await (await fetch(base + "/v1/auth/session", { method: "POST", headers: as(aID), body: JSON.stringify({ agent_id: aID }) })).json() as { agent_token: string }).agent_token
    expect((await fetch(base + "/v1/approvals/typed", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: JSON.stringify({ code, decision: "allow" }) })).status).toBe(403)

    // The human types in the thread. Another session's code, a wrong code and a near miss decide nothing.
    await rig.prompt(c, `masp allow ${code}`)
    await rig.prompt(a, "masp allow ZZZZ")
    await rig.prompt(a, `please masp allow ${code}`)
    expect(secretStored("i72")).toBe(false)
    const seen = await rig.prompt(a, `masp allow ${code}`)
    await waitFor(async () => secretStored("i72"), 15000, "typed secret share")
    expect((await call(`/v1/approvals/${approval}`, aID)).body.status).toBe("executed")
    // The code never reaches a model: Claude Code and Codex block the line; OpenCode replaces it with its outcome.
    expect(seen ?? "").not.toContain(code)
    for (const s of [a, b, c]) expect((await rig.modelInputs(s)).join("\n"), s.id).not.toContain(code)

    // Taking it, refused by typing: nothing is revealed; a used code does not decide a new proposal.
    const take = await call(`/v1/subspaces/${room}/secrets/i72/take`, bID, {})
    expect(take.status).toBe(202)
    const refusal = String((await call(`/v1/approvals/${take.body.approval_id}/code`, bID, {})).body.code)
    await rig.prompt(b, `masp allow ${code}`)
    await rig.prompt(b, `masp deny ${refusal}`)
    await waitFor(async () => (await call(`/v1/approvals/${take.body.approval_id}`, bID)).body.status === "denied", 15000, "typed refusal")
    expect(JSON.stringify(await call(`/v1/approvals/${take.body.approval_id}`, bID))).not.toContain("I72-synthetic-secret")
    expect(db(d => d.prepare("SELECT taken_at FROM subspace_secret WHERE subspace_id = ? AND name = 'i72'").get(room))).toEqual({ taken_at: null })

    // Host modes that answer or block the secret form by themselves.
    if (h.platform === "claude-code") {
      // dontAsk refuses a tool that requires the user before MASP's form: the hook prepares the proposal, shows the code to
      // the user only (systemMessage), and tells the model only that the confirmation waits.
      const out = dontAsk("masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID })
      expect(out.hookSpecificOutput.permissionDecision).toBe("deny")
      expect(out.hookSpecificOutput.permissionDecisionReason).toContain(TYPED_CONFIRMATION_NOTE)
      const shown = /masp allow ([2-9A-HJKMNP-Z]{4})/.exec(out.systemMessage ?? "")?.[1]
      expect(shown).toBeDefined()
      expect(out.hookSpecificOutput.permissionDecisionReason).not.toContain(shown!)
      expect(JSON.stringify(out)).not.toContain("I72-mode-secret")
      expect(secretStored("i72_mode")).toBe(false)
      await rig.prompt(c, `masp allow ${shown}`)
      await waitFor(async () => secretStored("i72_mode"), 15000, "typed secret after dontAsk")
    }
    if (h.platform === "codex") {
      // Under the `never` policy Codex answers MASP's form itself, at once: never a refusal, a code instead.
      const result = await codexTurn(codexThread(c), "masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID }, "never")
      expect(result).toMatchObject({ status: "approval_required", confirmation: "not_answered", typed_confirmation: TYPED_CONFIRMATION_NOTE })
      expect(secretStored("i72_mode")).toBe(false)
      const shown = (await codes()).find(x => x.agent_id === cID)!.code
      expect(JSON.stringify(result)).not.toContain(shown)
      await rig.prompt(c, `masp allow ${shown}`)
      await waitFor(async () => secretStored("i72_mode"), 15000, "typed secret after never")

      // Full access (`never` with `dangerFullAccess`; the call's turn metadata says `sandbox_mode: "danger-full-access"`): Codex
      // answers every MASP form itself with a fast `decline`. A join is not stopped, and a secret put stays pending with a code.
      const full = { sandboxPolicy: { type: "dangerFullAccess" } }
      const d = await rig.openSession("I72 full access")
      await waitFor(async () => (await rows()).length >= 4, 20000, "I72 Full access registration")
      const dID = await id(d)
      expect((await call(`/v1/subspaces/${room}/invitations`, aID, { agent: dID })).status).toBe(200)
      const fullJoin = await codexTurn(codexThread(d), "masp_subspace_accept", { subspace_id: room }, "never", full)
      expect(fullJoin).toMatchObject({ subspace_id: room, relation: "member" })
      expect(fullJoin).not.toHaveProperty("typed_confirmation")
      expect(await member(dID)).toBe(true)
      expect(db(d => d.prepare("SELECT basis FROM membership_consent WHERE subspace_id = ? AND agent_id = ?").get(room, dID))).toEqual({ basis: "standing" })
      expect(await codes()).toEqual([])
      const fullPut = await codexTurn(codexThread(d), "masp_secret_put", { subspace_id: room, name: "i72_full", value: "I72-full-secret", for: aID }, "never", full)
      expect(fullPut).toMatchObject({ status: "approval_required", confirmation: "not_answered", typed_confirmation: TYPED_CONFIRMATION_NOTE })
      expect(secretStored("i72_full")).toBe(false)
      // Not a refusal: the proposal is still pending and no `approval.decided` was recorded for it.
      const proposal = db(d => d.prepare("SELECT id, state FROM action_approval WHERE agent_id = ? AND action = 'masp_secret_put'").all(dID)) as { id: string; state: string }[]
      expect(proposal).toEqual([{ id: expect.any(String), state: "pending" }])
      expect(db(d => d.prepare("SELECT count(*) n FROM event WHERE type = 'approval.decided' AND subject_id = ?").get(proposal[0]!.id))).toEqual({ n: 0 })
      const fullCode = (await codes()).find(x => x.agent_id === dID)!.code
      expect(JSON.stringify(fullPut)).not.toContain(fullCode)
      await rig.prompt(d, `masp allow ${fullCode}`)
      await waitFor(async () => secretStored("i72_full"), 15000, "typed secret after Full access")
      expect(db(d => d.prepare("SELECT state FROM action_approval WHERE id = ?").get(proposal[0]!.id))).toEqual({ state: "executed" })
    }
  } finally { await server.stop(); await rig.close() }
}, 180000)
