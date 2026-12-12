import { json } from "./send.js"

// `masp secrets list | retire <name>` (LLD 15 §9.3): the owner's view of the global secrets over the same HTTP the dashboard
// uses. Names, short hash ids, who put each and who took it. No command shows or takes a value.

type Secret = { name: string; short_id: string; revision: number; put_by: string; put_at: number; retired_at: number | null; superseded_at: number | null; taken_by: { handle: string; first_at: number; count: number }[] }
const when = (at: number): string => new Date(at).toISOString().replace("T", " ").slice(0, 16)

export async function secretsCommand(server: string, argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const [sub, name] = argv
  if (sub === "list") {
    const r = await json<{ secrets: Secret[]; error?: string }>(`${server}/v1/secrets`)
    if (r.status !== 200) { console.error(r.body.error ?? `HTTP ${r.status}`); return 1 }
    const current = r.body.secrets.filter((s) => s.superseded_at === null)
    if (current.length === 0) { out("no global secrets"); return 0 }
    for (const s of current) {
      const takers = s.taken_by.map((t) => `${t.handle}×${t.count}`).join(", ") || "nobody yet"
      out(`${s.name.padEnd(28)}  ${s.retired_at ? "retired" : "current"}  ${s.short_id}  r${s.revision}  by ${s.put_by} ${when(s.put_at)}  taken by ${takers}`)
    }
    return 0
  }
  if (sub === "retire" && name) {
    const r = await json<{ error?: string }>(`${server}/v1/secrets/${encodeURIComponent(name)}/retire`, { method: "POST" })
    if (r.status === 200) { out(`retired the global secret ${name}: no agent can take it again`); return 0 }
    console.error(r.body.error ?? `HTTP ${r.status}`)
    return 1
  }
  console.error("usage: masp secrets list | retire <name>")
  return 2
}
