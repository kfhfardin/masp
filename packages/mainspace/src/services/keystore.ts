import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

// MainSpace's encryption keys (secret.key, connector.key) live in the operating system's protected store, not as plain
// files beside the database: Windows DPAPI (bound to the Windows user), the macOS Keychain, or libsecret on Linux. A copy
// of the data directory alone then opens nothing. MASP_KEY_STORE: `auto` (default: Windows and macOS use the system
// store, Linux keeps the file, since a service started at boot has no unlocked keyring), `system` (required on every
// platform), `file` (the plain file, as before 0.12.5).

/** Left where a key file was, so a MainSpace older than the key store stops with an error instead of making a new key. */
export const MOVED_STUB = "moved-to-the-system-key-store: this file is not a key (MASP_KEY_STORE)\n"

export interface KeyVault {
  readonly kind: "dpapi" | "keychain" | "libsecret"
  /** The stored text, undefined when there is none. Throws when the store cannot be read. */
  read(name: string): string | undefined
  write(name: string, text: string): void
}

type Run = (command: string, args: string[], input: string) => { status: number | null; stdout: string; stderr: string; error?: Error }
const run: Run = (command, args, input) => {
  const r = spawnSync(command, args, { input, encoding: "utf8", windowsHide: true, timeout: 20_000 })
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ...(r.error ? { error: r.error } : {}) }
}
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64")
const unb64 = (text: string) => Buffer.from(text.trim(), "base64").toString("utf8")

/** The system store for this platform, or undefined where none is used. */
export function systemVault(dataDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, exec: Run = run): KeyVault | undefined {
  const mode = env.MASP_KEY_STORE ?? "auto"
  if (mode === "file") return undefined
  if (mode !== "auto" && mode !== "system") throw new Error(`MASP_KEY_STORE must be auto, system or file, not "${mode}"`)
  // One data directory, one set of entries: a second MainSpace (tests, a side-by-side trial) never reads another's keys.
  const account = (name: string) => `${name}@${createHash("sha256").update(resolve(dataDir)).digest("hex").slice(0, 16)}`
  const fail = (what: string, r: ReturnType<Run>) => new Error(`${what}: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}`)

  if (platform === "win32") {
    const shell = join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const dpapi = (op: "Protect" | "Unprotect", name: string, input: string) => {
      const script = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$i=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());` +
        `$e=[Text.Encoding]::UTF8.GetBytes('masp:${name}');[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($i,$e,'CurrentUser'))`
      const r = exec(shell, ["-NoProfile", "-NonInteractive", "-Command", script], input)
      if (r.status !== 0 || r.error) throw fail(`Windows DPAPI could not ${op.toLowerCase()} ${name}`, r)
      return r.stdout.trim()
    }
    return {
      kind: "dpapi",
      read: (name) => {
        const blob = join(dataDir, `${name}.dpapi`)
        return existsSync(blob) ? unb64(dpapi("Unprotect", name, readFileSync(blob, "utf8"))) : undefined
      },
      write: (name, text) => {
        const blob = join(dataDir, `${name}.dpapi`), temp = `${blob}.${process.pid}.tmp`
        writeFileSync(temp, dpapi("Protect", name, b64(text)) + "\n", { mode: 0o600 })
        renameSync(temp, blob)
      },
    }
  }
  if (platform === "darwin") {
    if (mode === "auto" && !existsSync("/usr/bin/security")) return undefined
    return {
      kind: "keychain",
      read: (name) => {
        const r = exec("/usr/bin/security", ["find-generic-password", "-s", "masp", "-a", account(name), "-w"], "")
        if (r.status === 44) return undefined // errSecItemNotFound
        if (r.status !== 0 || r.error) throw fail(`the Keychain could not read ${name}`, r)
        return unb64(r.stdout)
      },
      // `security -i` reads the command from standard input, so the value never appears in a process list.
      write: (name, text) => {
        const r = exec("/usr/bin/security", ["-i"], `add-generic-password -U -s masp -a ${account(name)} -l "MASP ${name}" -w ${b64(text)}\n`)
        if (r.status !== 0 || r.error || /error/i.test(r.stderr)) throw fail(`the Keychain could not store ${name}`, r)
      },
    }
  }
  if (mode === "auto") return undefined
  return {
    kind: "libsecret",
    read: (name) => {
      const r = exec("secret-tool", ["lookup", "service", "masp", "account", account(name)], "")
      if (r.error) throw fail(`libsecret (secret-tool) could not read ${name}`, r)
      if (r.status !== 0) { if (r.stderr.trim()) throw fail(`libsecret could not read ${name}`, r); return undefined }
      return unb64(r.stdout)
    },
    write: (name, text) => {
      const r = exec("secret-tool", ["store", `--label=MASP ${name}`, "service", "masp", "account", account(name)], b64(text))
      if (r.status !== 0 || r.error) throw fail(`libsecret could not store ${name}`, r)
    },
  }
}

/**
 * The text of one key, from the system store when one is used, created by `create` on first use. A plain key file left
 * from before is moved into the store, read back to prove it, and replaced by MOVED_STUB. A key that exists is never
 * replaced: when the store cannot be read, this throws rather than make a new key that would orphan sealed data.
 */
export function protectedKeyText(name: string, dataDir: string, create: () => string, vault: KeyVault | undefined): string {
  const path = join(dataDir, name)
  const plain = existsSync(path) ? readFileSync(path, "utf8") : undefined
  const legacy = plain !== undefined && plain !== MOVED_STUB ? plain : undefined
  if (!vault) {
    if (plain === MOVED_STUB) throw new Error(`${name} is in the system key store; set MASP_KEY_STORE=auto or system to read it`)
    if (legacy !== undefined) return legacy
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const text = create()
    try { writeFileSync(path, text, { mode: 0o600, flag: "wx" }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      return readFileSync(path, "utf8")
    }
    try { chmodSync(path, 0o600) } catch { /* Windows: the ACL of the data dir applies */ }
    return text
  }
  const stored = vault.read(name)
  if (stored !== undefined) {
    if (legacy !== undefined && legacy.trim() !== stored.trim()) throw new Error(`${name} and the key in the system store differ; restore the right one before starting MainSpace`)
    if (legacy !== undefined) retire(path)
    return stored
  }
  if (plain === MOVED_STUB) throw new Error(`${name} was moved to the system key store, which no longer holds it; restore it from a backup`)
  // A new key is claimed as a file first (exclusive create), so two processes starting together agree on one key.
  const text = legacy ?? claim(path, dataDir, create)
  if (text === undefined) {
    const moved = vault.read(name)
    if (moved === undefined) throw new Error(`${name} is not in the system key store yet; start MainSpace again`)
    return moved
  }
  vault.write(name, text)
  if (vault.read(name)?.trim() !== text.trim()) throw new Error(`${name} did not read back from the system key store; it is left where it was`)
  retire(path)
  return text
}

/** The new key's text; or the other process's text when it claimed first; undefined when that one already moved it. */
function claim(path: string, dataDir: string, create: () => string): string | undefined {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const text = create()
  try { writeFileSync(path, text, { mode: 0o600, flag: "wx" }); return text } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  const other = readFileSync(path, "utf8")
  return other === MOVED_STUB ? undefined : other
}

function retire(path: string): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, MOVED_STUB, { mode: 0o600 })
  try { renameSync(temp, path) } catch { unlinkSync(temp); throw new Error(`${path} could not be replaced after its move to the system key store`) }
}
