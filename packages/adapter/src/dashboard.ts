import { CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { DATA_FILES } from "@masp/shared"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { launch } from "./install/process.js"

// `masp-adapter dashboard`: open the local dashboard already signed in as the owner, with no key to paste. The owner key
// never leaves this machine's data directory: it asks MainSpace for a one-time code (one use, one minute) that the
// page reads from the URL fragment and trades for the owner cookie (POST /v1/auth/link, /v1/auth/link/redeem).

// The system's own opener by absolute path, never a shell or a PATH lookup; undefined when there is none.
function browserCommand(url: string): { file: string; args: string[] } | undefined {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? process.env.windir
    const file = root ? join(root, "System32", "rundll32.exe") : undefined
    return file && existsSync(file) ? { file, args: ["url.dll,FileProtocolHandler", url] } : undefined
  }
  const file = (process.platform === "darwin" ? ["/usr/bin/open"] : ["/usr/bin/xdg-open", "/usr/local/bin/xdg-open"]).find(f => existsSync(f))
  return file ? { file, args: [url] } : undefined
}

export async function openDashboard(data: string, server: string, opts: { open: boolean; quiet?: boolean }): Promise<number> {
  const say = (line: string) => { if (!opts.quiet) console.log(line) }
  let key: string
  try { key = readFileSync(join(data, DATA_FILES.ownerKey), "utf8").trim() } catch {
    say(`No owner key in ${data}. The dashboard at ${server} signs in with owner.key from the MainSpace data directory.`)
    return 1
  }
  let code: string
  try {
    const res = await fetch(`${server}/v1/auth/link`, { method: "POST", headers: { authorization: "Bearer " + key, origin: server }, signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
    const body = await res.json().catch(() => ({})) as { code?: unknown; error?: unknown }
    if (!res.ok || typeof body.code !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(body.code)) {
      say(res.status === 404 ? `MainSpace at ${server} is older than this adapter; open ${server} and sign in with owner.key.` : `MainSpace at ${server} refused the sign-in link (${typeof body.error === "string" ? body.error : res.status}).`)
      return 1
    }
    code = body.code
  } catch {
    say(`MainSpace is not answering at ${server}. Check it with: masp-adapter doctor`)
    return 1
  }
  const url = `${server}/#login=${code}`
  const opener = opts.open ? browserCommand(url) : undefined
  if (opener) {
    launch(opener.file, opener.args)
    say(`Opened the MASP dashboard at ${server}, signed in. If no browser appeared, run masp-adapter dashboard --no-open.`)
    return 0
  }
  say(`Open this link within a minute to sign in to the MASP dashboard (it works once):\n  ${url}`)
  return 0
}
