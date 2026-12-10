import { json } from "./send.js"

/** A value typed with no echo when stdin is a terminal, else stdin read whole (one trailing newline dropped). Never an argument, so it is in no shell history. */
export async function readValue(prompt: string, input: NodeJS.ReadStream = process.stdin, write: (s: string) => void = (s) => process.stderr.write(s)): Promise<string> {
  if (!input.isTTY) {
    let text = ""
    for await (const chunk of input) text += String(chunk)
    return text.replace(/\r?\n$/, "")
  }
  write(prompt)
  input.setRawMode(true)
  input.resume()
  return await new Promise<string>((resolve, reject) => {
    let value = ""
    const done = (fn: () => void) => { input.setRawMode(false); input.pause(); input.off("data", onData); write("\n"); fn() }
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(value))
        if (ch === "\u0003") return done(() => reject(new Error("cancelled")))
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    input.on("data", onData)
  })
}

// `masp connector …` (LLD 15 §6.7): the owner's command-line face of the connector catalog, over the same HTTP the
// dashboard uses. No command takes a raw command line or URL (D2): a share names an entry a host already has.

type Listing = { name: string; state: string; scope: string | null; version: string | null; revision: number | null; category: string; origin: string; shared_by: string | null; tools: string[]; tools_listed_at: number | null; slots: string[]; owner_ceiling: string | null; overrides: { scope: string; state: string }[]; use: { calls: number; agents: number } }
type Share = { created_at: number; handle: string | null; platform: string; via: string; name: string; scope_kind: string; scope_value: string; action: string; result: string }

const flag = (argv: string[], name: string): string | undefined => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const when = (at: number): string => new Date(at).toISOString().replace("T", " ").slice(0, 16)
const USAGE = "usage: masp connector list | shares [--since 1h|24h|7d|30d] | inventory | tools <name> | share --from <host> <name> [--scope all|host] | off <name> | on <name> | retire <name> | restore <name> <revision> | override <name> --scope <set> (--off | --remove | --from <host> <entry>) | restrict [--connector x] [--tool y] [--host p] [--space k] | restrict --clear <id> | limit <name> --ceiling <set>|none | secret <name> <slot>"

export async function connectorCommand(server: string, argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const base = `${server}/v1/connectors`
  const [sub, name] = argv
  const body = (value: unknown, method = "POST"): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(value) })
  const report = (r: { status: number; body: unknown }, done: string): number => {
    if (r.status === 200) { out(done); return 0 }
    const b = (r.body ?? {}) as { error?: string; hint?: string; failed?: string[] }
    console.error(`${b.error ?? `HTTP ${r.status}`}${b.hint ? `: ${b.hint}` : ""}${b.failed ? ` (${b.failed.join("; ")})` : ""}`)
    return 1
  }
  const at = (n: string) => `${base}/${encodeURIComponent(n)}`

  switch (sub) {
    case "list":
    case "tools": {
      const r = await json<{ connectors: Listing[] }>(base)
      if (r.status !== 200) return report(r, "")
      if (sub === "tools") {
        const one = r.body.connectors.find((c) => c.name === name)
        if (!one) { console.error("NOT_FOUND"); return 1 }
        out(`${one.name}: ${one.tools.length} tools${one.tools_listed_at ? `, listed ${when(one.tools_listed_at)}` : ""}`)
        for (const tool of one.tools) out(`  ${tool}`)
        return 0
      }
      if (r.body.connectors.length === 0) { out("no connectors shared"); return 0 }
      for (const c of r.body.connectors) {
        out(`${c.name.padEnd(24)}  ${c.state.padEnd(9)}  ${(c.scope ?? "-").padEnd(18)}  ${(c.version ?? "-").padEnd(10)}  r${c.revision ?? "-"}  ${c.category.padEnd(9)}  ${String(c.tools.length).padStart(3)} tools  ${c.use.agents} agents/30d  by ${c.shared_by ?? "-"}${c.owner_ceiling ? `  ceiling ${c.owner_ceiling}` : ""}${c.overrides.map((o) => `  ${o.state} at ${o.scope}`).join("")}`)
      }
      return 0
    }
    case "shares": {
      const r = await json<{ shares: Share[] }>(`${base}/shares?since=${encodeURIComponent(flag(argv, "--since") ?? "7d")}`)
      if (r.status !== 200) return report(r, "")
      if (r.body.shares.length === 0) { out("no shares"); return 0 }
      for (const s of r.body.shares) out(`${when(s.created_at)}  ${(s.handle ?? "owner").padEnd(18)}  ${s.action.padEnd(8)}  ${s.name.padEnd(24)}  ${(s.scope_kind === "all" || s.scope_kind === "" ? s.scope_kind || "-" : `${s.scope_kind}/${s.scope_value}`).padEnd(18)}  ${s.result}`)
      return 0
    }
    case "inventory": {
      const r = await json<{ entries: { platform: string; file: string; name: string; accepted: boolean; first_seen_at: number }[] }>(`${base}/inventory`)
      if (r.status !== 200) return report(r, "")
      for (const e of r.body.entries) out(`${e.platform.padEnd(12)}  ${e.name.padEnd(24)}  ${e.accepted ? "accepted" : "not accepted"}  first seen ${when(e.first_seen_at)}  ${e.file}`)
      return 0
    }
    case "share": {
      const from = flag(argv, "--from"), scope = flag(argv, "--scope")
      const entry = argv.slice(1).find((a, i, rest) => !a.startsWith("--") && !["--from", "--scope"].includes(rest[i - 1] ?? ""))
      if (!from || !entry) { console.error(USAGE); return 2 }
      const r = await json<{ status?: string; names?: string[]; text?: string }>(`${base}/share`, body({ platform: from, name: entry, ...(scope ? { scope } : {}) }), 120_000)
      if (r.status === 200 && r.body.status === "need_env") { console.error(`VALUE_UNRESOLVED: the entry refers to ${r.body.names?.join(", ")}; share it from an agent on that host, whose environment has the values.`); return 1 }
      return report(r, r.body?.text ?? "shared")
    }
    case "off":
    case "on":
    case "retire":
      if (!name) { console.error(USAGE); return 2 }
      return report(await json(`${at(name)}/${sub}`, body({})), sub === "retire" ? `retired ${name}` : `${name} is ${sub}`)
    case "restore": {
      if (!name || !argv[2]) { console.error(USAGE); return 2 }
      const r = await json<{ revision?: number }>(`${at(name)}/restore/${encodeURIComponent(argv[2])}`, body({}))
      return report(r, `restored ${name} revision ${argv[2]} as revision ${r.body?.revision}`)
    }
    case "override": {
      const scope = flag(argv, "--scope"), off = argv.includes("--off"), remove = argv.includes("--remove"), from = flag(argv, "--from")
      // D15: another definition, from an entry one host already has: --from <host> <entry>.
      if (from !== undefined) {
        const entry = argv[argv.indexOf("--from") + 2]
        if (!name || !scope || !entry) { console.error(USAGE); return 2 }
        return report(await json(`${at(name)}/override/${encodeURIComponent(scope)}`, body({ from_platform: from, from_name: entry }, "PUT"), 120_000), `${name} uses ${from}'s ${entry} at ${scope}`)
      }
      if (!name || !scope || off === remove) { console.error(USAGE); return 2 }
      return report(await json(`${at(name)}/override/${encodeURIComponent(scope)}`, body({ off }, "PUT")), off ? `${name} is hidden at ${scope}` : `override of ${name} at ${scope} removed`)
    }
    case "restrict": {
      // D16: none by default. `restrict` lists; `restrict --clear <id>`; `restrict [--connector x] [--tool y] [--host p] [--space k]`.
      const clear = flag(argv, "--clear")
      if (clear !== undefined) return report(await json(`${base}/restrictions`, body({ clear: Number(clear) }, "PUT")), `restriction ${clear} cleared`)
      const set = { connector: flag(argv, "--connector"), tool: flag(argv, "--tool"), platform: flag(argv, "--host"), space: flag(argv, "--space") }
      if (Object.values(set).every((v) => v === undefined)) {
        const r = await json<{ restrictions: { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null }[] }>(`${base}/restrictions`)
        if (r.status !== 200) return report(r, "")
        if (r.body.restrictions.length === 0) { out("no restrictions: every agent the tree covers can call every tool"); return 0 }
        for (const x of r.body.restrictions) out(`${x.id}  connector ${x.connector ?? "*"}  tool ${x.tool ?? "*"}  host ${x.platform ?? "*"}  space ${x.space ?? "*"}`)
        return 0
      }
      const r = await json<{ id?: number }>(`${base}/restrictions`, body(set, "PUT"))
      return report(r, `restriction ${r.body?.id} set`)
    }
    case "secret": {
      // Phase 2 step 2: replace one sealed value (a rotated key) without sharing again; the value is prompted for, never an argument.
      const slot = argv[2]
      if (!name || !slot) { console.error(USAGE); return 2 }
      let value: string
      try { value = await readValue(`New value for ${slot} of ${name} (not shown): `) } catch { console.error("cancelled"); return 1 }
      const r = await json<{ revision?: number; result?: string }>(`${at(name)}/credentials/${encodeURIComponent(slot)}`, body({ value }, "PUT"), 120_000)
      return report(r, r.body?.result === "unchanged" ? `${name}: ${slot} already holds that value` : `${name}: ${slot} replaced; revision ${r.body?.revision} is in use from the next call`)
    }
    case "limit": {
      const ceiling = flag(argv, "--ceiling")
      if (!name || !ceiling) { console.error(USAGE); return 2 }
      return report(await json(at(name), body({ ceiling: ceiling === "none" ? null : ceiling }, "PATCH")), ceiling === "none" ? `${name} has no ceiling` : `${name} cannot be widened past ${ceiling}`)
    }
    default:
      console.error(USAGE)
      return 2
  }
}
