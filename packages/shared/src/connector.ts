import { createHash } from "node:crypto"
import { z } from "zod"
import { Platform } from "./register.js"

// LLD 15: common tools. The one contract every host's MCP entry is turned into, and the fixed
// functions that decide what a connector is. Nothing here reads a file or the network.

export const CONNECTOR_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/
export const RESERVED_CONNECTOR_NAMES = ["masp", "all", "self", "secrets", "none", "rules", "skills"] as const

export const ConnectorScopeKind = z.enum(["all", "host", "space"])
export type ConnectorScopeKind = z.infer<typeof ConnectorScopeKind>

export const ConnectorScope = z.object({ kind: ConnectorScopeKind, value: z.string() })
export type ConnectorScope = z.infer<typeof ConnectorScope>

export const SEALED = { sealed: true } as const
export const ConnectorValue = z.union([z.string(), z.object({ sealed: z.literal(true) }).strict()])
export type ConnectorValue = z.infer<typeof ConnectorValue>

const ToolLimits = z.object({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() }).strict()

export const StdioConnector = z
  .object({
    kind: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: z.record(ConnectorValue),
    instance: z.enum(["shared", "space", "agent"]).optional(),
    tools: ToolLimits.optional(),
  })
  .strict()

export const HttpConnector = z
  .object({
    kind: z.literal("http"),
    url: z.string().url(),
    headers: z.record(ConnectorValue),
    auth: z.enum(["none", "header", "oauth"]),
    instance: z.enum(["shared", "space", "agent"]).optional(),
    tools: ToolLimits.optional(),
  })
  .strict()

export const ConnectorDefinition = z.discriminatedUnion("kind", [StdioConnector, HttpConnector])
export type ConnectorDefinition = z.infer<typeof ConnectorDefinition>

/** A credential value taken out of a definition: where it sat, and its text with `${NAME}` for each variable it refers to. */
export type ConnectorSlot = { template: string; refs: string[] }

export type NormalizedEntry = {
  definition: ConnectorDefinition
  /** Slot name to value. Slot names: an env or header name, `arg:<index>`, `url:userinfo`, `url:query:<name>`. */
  slots: Record<string, ConnectorSlot>
  /** The host's own limits on this server's tools, to start `tools.deny` with. */
  denied: string[]
}

/** A host's entry name as a catalog name: lower case, every other character to `_`, runs joined, at most 40. */
export function connectorName(raw: string): string | undefined {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^([0-9])/, "c_$1")
    .slice(0, 40)
    .replace(/_+$/, "")
  if (!CONNECTOR_NAME_PATTERN.test(name)) return undefined
  if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name)) return undefined
  return name
}

export const SEALED_MARK = "‹sealed›"
const CREDENTIAL_FLAG = /^--?(?:[a-z0-9]+[-_])*(?:token|secret|password|passwd|api[-_]?key|apikey|access[-_]?key|auth|bearer|credential|credentials)$/i
const CREDENTIAL_QUERY = /^(?:[a-z0-9]+[-_])*(?:token|secret|password|key|apikey|api[-_]?key|access[-_]?token|auth|signature|sig)$/i
const KEY_PREFIX = /^(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpsr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})$/

/** Every `${NAME}`, `${NAME:-default}` (Claude Code) and `{env:NAME}` (OpenCode) in a value, rewritten to `${NAME}`. */
function slotOf(value: string): ConnectorSlot {
  const refs: string[] = []
  const template = value
    .replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => "${" + name + "}")
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g, (_, name: string) => {
      if (!refs.includes(name)) refs.push(name)
      return "${" + name + "}"
    })
  return { template, refs }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

/** Seals what is a credential inside an argument list: `--token=x`, `--api-key x`, a known key prefix, a connection string's userinfo. */
function sealArgs(args: string[], slots: Record<string, ConnectorSlot>): string[] {
  const out = [...args]
  for (let i = 0; i < out.length; i++) {
    const arg = out[i]!
    const eq = arg.indexOf("=")
    if (eq > 0 && CREDENTIAL_FLAG.test(arg.slice(0, eq))) {
      slots[`arg:${i}`] = slotOf(arg.slice(eq + 1))
      out[i] = arg.slice(0, eq + 1) + SEALED_MARK
    } else if (CREDENTIAL_FLAG.test(arg) && i + 1 < out.length && !out[i + 1]!.startsWith("-")) {
      slots[`arg:${i + 1}`] = slotOf(out[i + 1]!)
      out[i + 1] = SEALED_MARK
      i++
    } else if (KEY_PREFIX.test(arg)) {
      slots[`arg:${i}`] = slotOf(arg)
      out[i] = SEALED_MARK
    } else {
      const userinfo = /^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@(.+)$/i.exec(arg)
      if (userinfo) {
        slots[`arg:${i}`] = slotOf(userinfo[2]!)
        out[i] = `${userinfo[1]}${SEALED_MARK}@${userinfo[3]}`
      }
    }
  }
  return out
}

function sealUrl(raw: string, slots: Record<string, ConnectorSlot>): string {
  const url = new URL(raw)
  if (url.username || url.password) {
    slots["url:userinfo"] = slotOf(decodeURIComponent(url.password ? `${url.username}:${url.password}` : url.username))
    url.username = ""
    url.password = ""
  }
  for (const [name, value] of [...url.searchParams.entries()]) {
    if (CREDENTIAL_QUERY.test(name) || KEY_PREFIX.test(value)) {
      slots[`url:query:${name}`] = slotOf(value)
      url.searchParams.delete(name)
    }
  }
  return url.toString()
}

function sealRecord(values: Record<string, unknown>, slots: Record<string, ConnectorSlot>): Record<string, ConnectorValue> {
  const out: Record<string, ConnectorValue> = {}
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== "string") continue
    slots[name] = slotOf(value)
    out[name] = SEALED
  }
  return out
}

/**
 * Turns one host's own MCP entry into the one connector contract (LLD 15 §6.10). Every env and header value, and
 * every credential inside an argument or the URL, leaves the definition and comes back as a slot to be sealed.
 * Returns undefined for an entry that is disabled or that has neither a command nor a URL.
 */
export function normalizeEntry(platform: Platform, entry: unknown): NormalizedEntry | undefined {
  const raw = record(entry)
  if (raw.enabled === false || raw.disabled === true) return undefined
  const slots: Record<string, ConnectorSlot> = {}
  const denied = platform === "codex" ? strings(raw.disabled_tools) : []

  const url = typeof raw.url === "string" ? raw.url : undefined
  const command = platform === "opencode" ? strings(raw.command) : typeof raw.command === "string" ? [raw.command, ...strings(raw.args)] : []

  if (command.length > 0 && !url) {
    const env = sealRecord(record(platform === "opencode" ? raw.environment : raw.env), slots)
    if (platform === "codex") {
      for (const name of strings(raw.env_vars)) {
        slots[name] = { template: "${" + name + "}", refs: [name] }
        env[name] = SEALED
      }
    }
    const [program, ...rest] = command
    return { definition: { kind: "stdio", command: program!, args: sealArgs(rest, slots), env }, slots, denied }
  }

  if (!url) return undefined
  const headers = sealRecord(record(platform === "codex" ? raw.http_headers : raw.headers), slots)
  if (platform === "codex") {
    if (typeof raw.bearer_token_env_var === "string") {
      slots.Authorization = { template: "Bearer ${" + raw.bearer_token_env_var + "}", refs: [raw.bearer_token_env_var] }
      headers.Authorization = SEALED
    }
    for (const [header, name] of Object.entries(record(raw.env_http_headers))) {
      if (typeof name !== "string") continue
      slots[header] = { template: "${" + name + "}", refs: [name] }
      headers[header] = SEALED
    }
  }
  let sealed: string
  try {
    sealed = sealUrl(url, slots)
  } catch {
    return undefined
  }
  const auth = Object.keys(headers).length > 0 || "url:userinfo" in slots || Object.keys(slots).some((slot) => slot.startsWith("url:query:")) ? "header" : raw.oauth === false ? "none" : "oauth"
  return { definition: { kind: "http", url: sealed, headers, auth }, slots, denied }
}

export type ConnectorParts = {
  /** What the connector is: `npm:<package>`, `pypi:<package>`, `oci:<image>`, `cmd:<program>[:<script>]`, `url:<host><path>`. */
  identity: string
  /** Where its code comes from. */
  source: string[]
  /** What it is pointed at. */
  target: string[]
  /** An exact release, or `unpinned`. */
  version: string
  sourceHash: string
  targetHash: string
  accountHash: string
  configKey: string
}

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const INTERPRETERS = new Set(["node", "nodejs", "python", "python3", "py", "deno", "bun", "ruby", "php", "tsx", "ts-node"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash"])

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function program(file: string): string {
  return file
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|ps1)$/, "")
}

function directory(file: string): string {
  const normal = file.replace(/\\/g, "/")
  const at = normal.lastIndexOf("/")
  return at < 0 ? "" : normal.slice(0, at).toLowerCase()
}

function splitShell(line: string): string[] {
  const out: string[] = []
  for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) out.push(match[1] ?? match[2] ?? match[3]!)
  return out
}

/** Removes what only wraps the thing that runs: `cmd /c`, `sh -c "…"`, `env NAME=value`. */
function unwrap(tokens: string[], target: string[]): string[] {
  let rest = tokens
  for (let guard = 0; guard < 8 && rest.length > 0; guard++) {
    const head = program(rest[0]!)
    if (head === "cmd" && rest[1] !== undefined && /^\/[ck]$/i.test(rest[1])) {
      rest = rest.length === 3 ? splitShell(rest[2]!) : rest.slice(2)
    } else if (SHELLS.has(head) && rest[1] !== undefined && /^-l?c$/.test(rest[1]) && rest[2] !== undefined) {
      rest = [...splitShell(rest[2]), ...rest.slice(3)]
    } else if (head === "env") {
      let i = 1
      while (i < rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[i]!)) target.push(`env:${rest[i++]}`)
      rest = rest.slice(i)
    } else break
  }
  return rest
}

function flagValue(args: string[], i: number): [value: string | undefined, next: number] {
  const eq = args[i]!.indexOf("=")
  return eq > 0 ? [args[i]!.slice(eq + 1), i + 1] : [args[i + 1], i + 2]
}

function flagName(arg: string): string {
  const eq = arg.indexOf("=")
  return eq > 0 ? arg.slice(0, eq) : arg
}

type Runner = {
  scheme: "npm" | "pypi"
  /** Flags that say where code comes from (they take a value). */
  from: string[]
  /** Flags that take a value and are neither. */
  valued: string[]
  split: (spec: string) => [name: string, version: string | undefined]
}

const NPM: Runner = {
  scheme: "npm",
  from: ["--registry", "-p", "--package"],
  valued: ["-c", "--call", "--cache", "--userconfig"],
  split: (spec) => {
    const at = spec.lastIndexOf("@")
    return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, undefined]
  },
}

const PYPI: Runner = {
  scheme: "pypi",
  from: ["--from", "--index-url", "-i", "--extra-index-url", "--index", "--default-index", "--find-links", "-f", "--with", "--spec"],
  valued: ["--python", "-p", "--cache-dir"],
  split: (spec) => {
    const match = /^([A-Za-z0-9._-]+(?:\[[^\]]*\])?)(?:==|@)(.+)$/.exec(spec)
    return match ? [match[1]!, match[2]!] : [spec, undefined]
  },
}

function runnerOf(tokens: string[]): [runner: Runner, args: string[]] | undefined {
  const head = program(tokens[0]!)
  const second = tokens[1]
  if (head === "npx" || head === "bunx") return [NPM, tokens.slice(1)]
  if ((head === "pnpm" || head === "yarn") && second === "dlx") return [NPM, tokens.slice(2)]
  if (head === "npm" && (second === "exec" || second === "x")) return [NPM, tokens.slice(2).filter((arg) => arg !== "--")]
  if (head === "uvx") return [PYPI, tokens.slice(1)]
  if (head === "uv" && second === "tool" && tokens[2] === "run") return [PYPI, tokens.slice(3)]
  if (head === "pipx" && second === "run") return [PYPI, tokens.slice(2)]
  return undefined
}

function packageParts(runner: Runner, args: string[], source: string[], target: string[]): [identity: string, version: string] | undefined {
  let i = 0
  while (i < args.length && args[i]!.startsWith("-")) {
    const name = flagName(args[i]!)
    if (runner.from.includes(name)) {
      const [value, next] = flagValue(args, i)
      source.push(`${name}=${value ?? ""}`)
      i = next
    } else if (runner.valued.includes(name)) {
      const [value, next] = flagValue(args, i)
      target.push(`${name}=${value ?? ""}`)
      i = next
    } else i++
  }
  const spec = args[i]
  if (spec === undefined) return undefined
  const [name, version] = runner.split(spec)
  // A package given by path, URL or git reference is code from somewhere else, not a registry package.
  if (/[/\\]/.test(name.replace(/^@[^/]+\//, "")) || /^(?:https?|git|file)[:+]/i.test(name)) source.push(`spec=${spec}`)
  target.push(...args.slice(i + 1))
  return [`${runner.scheme}:${name.toLowerCase()}`, version !== undefined && EXACT_VERSION.test(version) ? version : "unpinned"]
}

const DOCKER_VALUED = new Set(["-e", "--env", "-v", "--volume", "-p", "--publish", "--name", "--network", "--net", "--mount", "-w", "--workdir", "-u", "--user", "--entrypoint", "--env-file", "--add-host", "-l", "--label", "--platform", "--pull", "-h", "--hostname", "--memory", "-m", "--cpus"])
const DOCKER_IGNORED = new Set(["--rm", "-i", "-t", "-it", "-ti", "--interactive", "--tty", "--init", "-d", "--detach"])

function dockerParts(args: string[], source: string[], target: string[]): [identity: string, version: string] | undefined {
  let i = 0
  while (i < args.length && args[i]!.startsWith("-")) {
    const name = flagName(args[i]!)
    if (DOCKER_IGNORED.has(name)) i++
    else if (DOCKER_VALUED.has(name)) {
      const [value, next] = flagValue(args, i)
      target.push(`${name}=${value ?? ""}`)
      i = next
    } else target.push(args[i++]!)
  }
  const image = args[i]
  if (image === undefined) return undefined
  const [reference, digest] = image.split("@") as [string, string | undefined]
  const slash = reference.indexOf("/")
  const first = slash < 0 ? "" : reference.slice(0, slash)
  const hasRegistry = first.includes(".") || first.includes(":") || first === "localhost"
  const path = hasRegistry ? reference.slice(slash + 1) : reference
  const colon = path.lastIndexOf(":")
  const repository = colon < 0 ? path : path.slice(0, colon)
  const tag = colon < 0 ? undefined : path.slice(colon + 1)
  source.push(`registry=${hasRegistry ? first.toLowerCase() : "docker.io"}`)
  target.push(...args.slice(i + 1))
  return [`oci:${repository.toLowerCase()}`, digest ?? (tag !== undefined && EXACT_VERSION.test(tag.replace(/^v/, "")) ? tag.replace(/^v/, "") : "unpinned")]
}

/**
 * The fixed parts of a definition (LLD 15 §6.10): what the connector is, where its code comes from, what it is
 * pointed at, which release, and whose credentials. `fingerprints` maps a sealed slot to the keyed hash of its
 * value; without it the account is the slot names alone. The same definition always gives the same parts.
 */
export function connectorParts(definition: ConnectorDefinition, fingerprints: Record<string, string> = {}): ConnectorParts {
  const source: string[] = []
  const target: string[] = []
  let identity: string
  let version = "unpinned"
  const values = definition.kind === "stdio" ? definition.env : definition.headers

  if (definition.kind === "http") {
    const url = new URL(definition.url)
    identity = `url:${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, "").toLowerCase()}`
    source.push(`scheme=${url.protocol.replace(":", "")}`, `port=${url.port || (url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "")}`)
    if (url.search) target.push(url.search)
  } else {
    const tokens = unwrap([definition.command, ...definition.args], target)
    const first = tokens[0] ?? definition.command
    const runner = runnerOf(tokens)
    const packaged = runner ? packageParts(runner[0], runner[1], source, target) : undefined
    const docker = !packaged && program(first) === "docker" && tokens[1] === "run" ? dockerParts(tokens.slice(2), source, target) : undefined
    if (packaged ?? docker) {
      ;[identity, version] = (packaged ?? docker)!
    } else {
      const name = program(first)
      const where = directory(first)
      if (where) source.push(`dir=${where}`)
      if (INTERPRETERS.has(name)) {
        const at = tokens.findIndex((token, i) => i > 0 && !token.startsWith("-"))
        const script = at < 0 ? undefined : tokens[at]
        if (script !== undefined) {
          const scriptDir = directory(script)
          if (scriptDir) source.push(`script_dir=${scriptDir}`)
          identity = `cmd:${name}:${program(script)}`
          target.push(...tokens.slice(1, at), ...tokens.slice(at + 1))
        } else {
          identity = `cmd:${name}`
          target.push(...tokens.slice(1))
        }
      } else {
        identity = `cmd:${name}`
        target.push(...tokens.slice(1))
      }
    }
  }

  const slots: [string, string][] = []
  for (const name of Object.keys(values).sort()) {
    const value = values[name]!
    if (typeof value === "string") target.push(`${name}=${value}`)
    else slots.push([name, fingerprints[name] ?? ""])
  }
  for (const name of Object.keys(fingerprints).sort()) {
    if (!(name in values)) slots.push([name, fingerprints[name]!])
  }

  const sourceHash = hash(source)
  const targetHash = hash(target)
  const accountHash = hash(slots)
  return { identity, source, target, version, sourceHash, targetHash, accountHash, configKey: hash([sourceHash, targetHash, version, accountHash]) }
}

/** Compares two exact versions: negative when `a` is lower. Undefined when either is not an exact version. */
export function compareVersions(a: string, b: string): number | undefined {
  if (!EXACT_VERSION.test(a) || !EXACT_VERSION.test(b)) return undefined
  const parse = (v: string) => {
    const [core, pre] = v.split("+")[0]!.split(/-(.*)/s) as [string, string | undefined]
    return { core: core.split(".").map(Number), pre }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!
  if (x.pre === y.pre) return 0
  if (x.pre === undefined) return 1
  if (y.pre === undefined) return -1
  const xs = x.pre.split(".")
  const ys = y.pre.split(".")
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    if (xs[i] === undefined) return -1
    if (ys[i] === undefined) return 1
    if (xs[i] === ys[i]) continue
    const xn = /^\d+$/.test(xs[i]!)
    const yn = /^\d+$/.test(ys[i]!)
    if (xn && yn) return Number(xs[i]) - Number(ys[i])
    if (xn !== yn) return xn ? -1 : 1
    return xs[i]! < ys[i]! ? -1 : 1
  }
  return 0
}

/**
 * LLD 15 §6.8: what a share carries. A name and a scope; in the second step, the values of the variables the host's
 * entry names. Strict: a request that carries a definition, a command or a URL is refused whole.
 */
export const ConnectorShareRequest = z
  .object({
    name: z.string().min(1).max(100),
    scope: z.enum(["all", "host", "space", "none"]).optional(),
    env_values: z.record(z.string().max(8192)).optional(),
    via: z.enum(["thread", "port"]).optional(),
    /** The owner's own share only: the host whose entry is meant. */
    platform: z.string().optional(),
  })
  .strict()
export type ConnectorShareRequest = z.infer<typeof ConnectorShareRequest>

/** LLD 15 §6.4: one call of one tool of a common connector. */
export const ConnectorCallRequest = z
  .object({ connector: z.string().min(1).max(40), tool: z.string().min(1).max(200), arguments: z.record(z.unknown()).optional() })
  .strict()
export type ConnectorCallRequest = z.infer<typeof ConnectorCallRequest>
