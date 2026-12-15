import { DATA_FILES } from "@masp/shared"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SqliteRepository } from "./db/sqlite.js"
import { verifyState } from "./db/verify.js"
import { sealExistingRooms } from "./services/confidentiality.js"
import { Ledger } from "./services/ledger.js"
import { contentCipher, lazySecretKey } from "./services/secret.js"

// `masp protect-rooms` (LLD 09 §15.6): the one-time, backup-backed confidentiality migration for rooms created
// before 0.11. Runs only while MainSpace is stopped. Not core: it orchestrates a backup, the core
// sealExistingRooms and the existing read-only verify-state check.
export async function protectRooms(dataDir: string, backupDir: string | undefined, server: string): Promise<number> {
  if (!backupDir) { console.error("masp protect-rooms needs --backup-dir <new or empty directory>"); return 2 }
  if (existsSync(backupDir) && readdirSync(backupDir).length > 0) { console.error(`${backupDir} is not empty; choose a new directory`); return 2 }
  const dbPath = join(dataDir, DATA_FILES.db)
  if (!existsSync(dbPath)) { console.error(`no database at ${dbPath}`); return 2 }
  if (await running(server, dataDir)) { console.error("MainSpace is running. Stop the service first (masp service uninstall, or stop the process), then rerun."); return 2 }

  const key = lazySecretKey(process.env, dataDir)
  const cipher = contentCipher(key)
  if (cipher.open("check", cipher.seal("check", "ok")) !== "ok") { console.error("the encryption key does not round-trip; nothing was changed"); return 1 }

  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  const repo = SqliteRepository.open(dbPath, cipher)
  let report
  try {
    repo.migrate()
    const backup = join(backupDir, DATA_FILES.db)
    await repo.backupTo(backup)
    for (const f of readdirSync(dataDir)) if (f.endsWith(".key") || f.endsWith(".key.dpapi")) copyFileSync(join(dataDir, f), join(backupDir, f))
    if (verifyState(backup) !== 0) { console.error("the backup failed its integrity check; nothing was changed"); return 1 }
    console.log(`backup verified: ${backupDir} (it holds the old plaintext; protect it like the data directory)`)
    report = sealExistingRooms(repo, new Ledger(repo))
  } finally { repo.close() }

  console.log(JSON.stringify(report))
  if (report.mismatches.length || report.plaintext_left > 0) {
    console.error(`verification failed (${report.mismatches.length} mismatched messages, ${report.plaintext_left} plaintext values left). Restore ${join(backupDir, DATA_FILES.db)} before restarting.`)
    return 1
  }
  if (verifyState(dbPath, join(backupDir, DATA_FILES.db)) !== 0) return 1
  console.log("room content is sealed and the owner's observer memberships are ended. Start the service again.")
  return 0
}

async function running(server: string, dataDir: string): Promise<boolean> {
  try {
    const pid = Number(readFileSync(join(dataDir, DATA_FILES.pid), "utf8"))
    if (Number.isInteger(pid) && pid > 0) { process.kill(pid, 0); return true }
  } catch { /* no pid file, or no such process */ }
  try { return (await fetch(`${server}/healthz`, { signal: AbortSignal.timeout(1500) })).ok } catch { return false }
}
