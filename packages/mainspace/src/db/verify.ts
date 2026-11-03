import Database from "better-sqlite3"
import { createHash } from "node:crypto"

export function verifyState(path: string | undefined, baseline?: string): number {
  if (!path || path === "--runtime-only") {
    const db = new Database(":memory:")
    db.close()
    console.log(JSON.stringify({ runtime: "ok" }))
    return 0
  }
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    const integrity = db.pragma("quick_check") as { quick_check: string }[]
    if (integrity.some(row => row.quick_check !== "ok")) throw new Error("SQLite integrity check failed")
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
    const counts: Record<string, number> = {}
    const digests: Record<string, string> = {}
    for (const { name } of tables) {
      const table = '"' + name.replace(/"/g, '""') + '"'
      counts[name] = (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n
      if (["event", "subspace", "subspace_member", "subspace_message"].includes(name)) {
        const digest = createHash("sha256")
        for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).iterate()) digest.update(JSON.stringify(row) + "\n")
        digests[name] = digest.digest("hex")
      }
    }
    if (baseline) {
      const previous = new Database(baseline, { readonly: true, fileMustExist: true })
      try {
        const oldTables = previous.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
        for (const { name } of oldTables) {
          const table = '"' + name.replace(/"/g, '""') + '"'
          const columns = previous.pragma(`table_info(${table})`) as { name: string; pk: number }[]
          const keys = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name)
          if (!keys.length || name === "schema_version") continue
          const where = keys.map(k => '"' + k.replace(/"/g, '""') + '" = ?').join(" AND ")
          const lookup = db.prepare(`SELECT * FROM ${table} WHERE ${where}`)
          for (const raw of previous.prepare(`SELECT * FROM ${table}`).iterate()) {
            const row = raw as Record<string, unknown>
            const found = lookup.get(...keys.map(k => row[k])) as Record<string, unknown> | undefined
            if (!found) throw new Error(`Retained row missing in ${name}`)
            // The one approved rewrite (LLD 09 §15.6): plaintext message text replaced by its sealed form.
            const sealedNow = (c: string) => name === "subspace_message" && c === "text" && typeof found[c] === "string" && (found[c] as string).startsWith("enc1:") && !String(row[c]).startsWith("enc1:")
            if (["event", "subspace_message"].includes(name) && columns.some(c => !sealedNow(c.name) && JSON.stringify(row[c.name]) !== JSON.stringify(found[c.name]))) throw new Error(`Retained history changed in ${name}`)
          }
        }
      } finally { previous.close() }
    }
    console.log(JSON.stringify({ integrity: "ok", retained: baseline ? "verified" : undefined, schema: db.prepare("SELECT version FROM schema_version").get(), counts, digests }))
    return 0
  } finally { db.close() }
}
