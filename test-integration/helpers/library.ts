// Fixtures for the registry of rules and skills (LLD 17): requests as an Agent's own host adapter sends them, and the
// text of a rule or skill file. Test-only; nothing under src/ may import this.
import { createHash } from "node:crypto"
import { TASK_STEP, type Platform } from "@masp/shared"
import type { Rig } from "../harness/index.js"
import { authHeaders } from "./server.js"

export type Answer = { status: number; body: Record<string, any> }
const answer = async (r: Response): Promise<Answer> => ({ status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> })

export type Who = { base: string; agent: string; platform: Platform }
const as = (who: Who, path: string, body?: unknown, method = body === undefined ? "GET" : "POST", headers: Record<string, string> = {}) =>
  fetch(who.base + path, { method, headers: { ...authHeaders(who.base, who.agent, who.platform), ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }).then(answer)

export const sha = (text: string) => createHash("sha256").update(text).digest("hex")

export type Entry = { kind: "rule" | "skill"; scope: "space" | "all"; key: string; text: string; sources?: string[]; files?: { path: string; text?: string }[]; written?: boolean }
const line = (e: Entry) => ({ kind: e.kind, scope: e.scope, key: e.key, sha256: sha(e.text + (e.files ?? []).map((f) => `\n${f.path}\n${f.text ?? ""}`).join("")) })

/** The start manifest of what an adapter found (each entry with the folders that hold it, when given), answered with what MainSpace wants. */
export const manifest = (who: Who, entries: Entry[], fresh = false) => as(who, "/v1/catalogue/manifest", { entries: entries.map((e) => ({ ...line(e), ...(e.sources ? { sources: e.sources } : {}) })), ...(fresh ? { fresh: true } : {}) })
/** The entries MainSpace asked for, as the adapter then sends them. */
export const upload = (who: Who, entries: Entry[]) => as(who, "/v1/catalogue/upload", { entries: entries.map((e) => ({ ...line(e), text: e.text, sources: e.sources ?? [`${who.platform}:/${e.kind}s/${e.key}`], ...(e.files ? { files: e.files } : {}), ...(e.written ? { written: true } : {}) })) })
export const uploadRaw = (who: Who, body: string) => as(who, "/v1/catalogue/upload", body)
/** The keys an adapter holds for the check: rules and skill sections, with the table's stamp. */
export const keys = async (who: Who) => {
  const [rules, skills] = await Promise.all([as(who, "/v1/rules"), as(who, "/v1/skills")])
  return { version: rules.body.version as string, rules: (rules.body.rules ?? []) as { path: string; id: string }[], sections: (skills.body.sections ?? []) as { path: string; skill: string; derived: boolean; required: boolean }[], status: [rules.status, skills.status] }
}
export const keysIfChanged = (who: Who, version: string) => as(who, "/v1/rules", undefined, "GET", { "if-none-match": `"${version}"` })
export const texts = (who: Who, body: { rules?: string[]; sections?: string[]; inject?: string[]; ending?: boolean; [more: string]: unknown }) => as(who, "/v1/rules/texts", body)
/** masp_tool_find as the adapter serves it in process. */
export const find = (who: Who, body: Record<string, unknown>) => as(who, "/v1/connectors/find", body)

export const ruleFile = (title: string, when: string, body: string, more = "") => `---\ntitle: ${title}\n${when}\n${more}---\n${body}\n`
export const skillFile = (name: string, body: string, masp = "") => `---\nname: ${name}\ndescription: About ${name}.\n${masp ? `masp:\n${masp}` : "masp: {}\n"}---\n${body}\n`

/**
 * A tool attempt as a test of what one rule or skill gives reads it: without the one task line that a context's first
 * edit or command gets while no task was stated (LLD 17 §8.1). Which attempt is a context's first differs by harness;
 * the line itself is proved by the check's unit tests and I121.
 */
export const attemptOf = (rig: Rig) => async (...args: Parameters<Rig["toolAttempt"]>): ReturnType<Rig["toolAttempt"]> => {
  const out = await rig.toolAttempt(...args)
  return { ...out, given: out.given.split("\n").filter((line) => line !== TASK_STEP).join("\n") }
}
