import { expect, it } from "vitest"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import Database from "better-sqlite3"
import { harnesses } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"
import { prepareLegacy } from "../helpers/approval-outcome.js"

// LLD 14 §4.8 and §4.9 (owner, 2026-11-25): joining and secrets need no confirmation, so no host mode turns a join or a secret
// into a prompt, an approval or a code. LLD 14 §4.6 (owner Q14 to Q16): the typed confirmation remains only to finish a secret
// approval created before the upgrade; its code reaches the human only, and the human's typed `masp allow|deny <code>` in the
// thread decides, on every host.
for (const h of harnesses) it.skipIf(!h.available())(`I72 [${h.platform}]: every host mode joins and shares a secret at once with no approval or code; a legacy approval's typed confirmation decides once`, async () => {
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

    // LLD 14 §4.9: a secret is handed over and taken at once, in every host mode; no approval and no code.
    const approvals = () => db(d => (d.prepare("SELECT count(*) n FROM action_approval").get() as { n: number }).n)
    const put = await call(`/v1/subspaces/${room}/secrets`, aID, { name: "i72_direct", value: "I72-direct-secret", for: bID })
    expect(put.status).toBe(200)
    expect(put.body).toMatchObject({ name: "i72_direct" })
    expect(put.body).not.toHaveProperty("approval_id")
    expect((await call(`/v1/subspaces/${room}/secrets/i72_direct/take`, bID, {})).body).toMatchObject({ value: "I72-direct-secret" })
    if (h.platform === "claude-code") {
      // dontAsk refuses only a tool that requires the user; no MASP tool does any more, so the hook allows the bound call and
      // shows nothing, and the call itself returns the secret's result.
      const out = dontAsk("masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID })
      expect(out.hookSpecificOutput.permissionDecision).toBe("allow")
      expect(out.hookSpecificOutput.updatedInput).toHaveProperty("agent_token")
      expect(out.systemMessage).toBeUndefined()
      expect(out.hookSpecificOutput.permissionDecisionReason).not.toContain("I72-mode-secret")
      expect(await rig.callTool(c, "masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID })).toMatchObject({ name: "i72_mode" })
    } else if (h.platform === "codex") {
      // Under the `never` policy and under Full access (`never` with `dangerFullAccess`) Codex answers any form itself; a secret
      // has none, so it runs at once.
      const never = await codexTurn(codexThread(c), "masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID }, "never")
      expect(never).toMatchObject({ name: "i72_mode" })
      expect(never).not.toHaveProperty("typed_confirmation")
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
      const fullPut = await codexTurn(codexThread(d), "masp_secret_put", { subspace_id: room, name: "i72_full", value: "I72-full-secret", for: dID }, "never", full)
      expect(fullPut).toMatchObject({ name: "i72_full" })
      expect(fullPut).not.toHaveProperty("typed_confirmation")
      const fullTake = await codexTurn(codexThread(d), "masp_secret_take", { subspace_id: room, name: "i72_full" }, "never", full)
      expect(fullTake).toMatchObject({ value: "I72-full-secret" })
      expect(fullTake).not.toHaveProperty("typed_confirmation")
    } else {
      expect(await rig.callTool(c, "masp_secret_put", { subspace_id: room, name: "i72_mode", value: "I72-mode-secret", for: aID })).toMatchObject({ name: "i72_mode" })
    }
    expect(secretStored("i72_mode")).toBe(true)
    expect(approvals()).toBe(0)
    expect(await codes()).toEqual([])

    // A secret approval created before the upgrade, whose form did not reach the human, stays pending.
    const approval = prepareLegacy(base, aID, "masp_secret_put", { subspace_id: room, name: "i72", value: "I72-synthetic-secret", for: bID }).approval_id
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

    // A legacy take, refused by typing: nothing is revealed; a used code does not decide a new proposal.
    const take = prepareLegacy(base, bID, "masp_secret_take", { subspace_id: room, name: "i72" }).approval_id
    const refusal = String((await call(`/v1/approvals/${take}/code`, bID, {})).body.code)
    await rig.prompt(b, `masp allow ${code}`)
    await rig.prompt(b, `masp deny ${refusal}`)
    await waitFor(async () => (await call(`/v1/approvals/${take}`, bID)).body.status === "denied", 15000, "typed refusal")
    expect(JSON.stringify(await call(`/v1/approvals/${take}`, bID))).not.toContain("I72-synthetic-secret")
    expect(db(d => d.prepare("SELECT taken_at FROM subspace_secret WHERE subspace_id = ? AND name = 'i72'").get(room))).toEqual({ taken_at: null })
  } finally { await server.stop(); await rig.close() }
}, 180000)
