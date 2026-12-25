import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
// `node:module` is imported whole: the bundle's banner already declares `createRequire`, and a second one breaks it.
import nodeModule from "node:module"
import { delimiter, dirname, join, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import type { Embedder } from "./services/libraryEmbed.js"

// LLD 17 §8.5 (D19, D22): the optional embedding for search by meaning. `masp embed install` installs the runtime with
// npm into MASP's data directory and fetches the model's weights once, each file checked against a pinned SHA-256. The
// server is not built against it: it loads it from the data directory when it is there, and searches by words when it
// is not. The library is told to read the model from that folder only, so no query and no text ever leaves the machine.

const NAME = /^[A-Za-z0-9._-]+$/
const filePath = z.string().max(200).refine((p) => p.split("/").every((part) => NAME.test(part) && part !== "." && part !== ".."), "a relative path of plain names")
export const EmbedManifest = z.object({
  package: z.string().regex(/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
  version: z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/),
  model: z.string().max(120).refine((m) => m.split("/").length <= 2 && m.split("/").every((part) => NAME.test(part) && part !== "." && part !== ".."), "owner/name"),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  dims: z.number().int().min(1).max(4096),
  dtype: z.string().regex(/^[a-z0-9_]{1,16}$/),
  files: z.array(z.object({ path: filePath, sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().min(1).max(2_000_000_000) })).min(1).max(40),
}).strict()
export type EmbedManifest = z.infer<typeof EmbedManifest>

// What MASP installs unless the owner names another manifest: the library and model spike S5 measured (LLD 17 §14.1),
// the model at one revision of its repository, 8-bit quantized, 384 dimensions, 23 MB.
export const EMBED_MANIFEST: EmbedManifest = {
  package: "@huggingface/transformers",
  version: "4.3.2",
  model: "Xenova/all-MiniLM-L6-v2",
  revision: "751bff37182d3f1213fa05d7196b954e230abad9",
  dims: 384,
  dtype: "q8",
  files: [
    { path: "config.json", sha256: "7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7", size: 650 },
    { path: "tokenizer.json", sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0", size: 711661 },
    { path: "tokenizer_config.json", sha256: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3", size: 366 },
    { path: "onnx/model_quantized.onnx", sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1", size: 22972370 },
  ],
}
export const EMBED_WEIGHTS = "https://huggingface.co"

export const embedDir = (dataDir: string): string => join(dataDir, "embed")
const installedFile = (dataDir: string) => join(embedDir(dataDir), "installed.json")
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
const modelDir = (dataDir: string, manifest: EmbedManifest) => join(embedDir(dataDir), "models", ...manifest.model.split("/"))

// What is installed, as `masp embed install` left it: written last, after the model loaded and answered.
export function embedInstalled(dataDir: string): EmbedManifest | undefined {
  try { const parsed = EmbedManifest.safeParse(JSON.parse(readFileSync(installedFile(dataDir), "utf8"))); return parsed.success ? parsed.data : undefined } catch { return undefined }
}

// Where one file of the model comes from: the model's repository at its pinned revision, or a folder the owner names.
export function weightSource(source: string, manifest: EmbedManifest, path: string): { url: string } | { file: string } {
  if (/^https?:\/\//i.test(source)) return { url: `${source.replace(/\/+$/, "")}/${manifest.model}/resolve/${manifest.revision}/${path}` }
  return { file: join(source, ...path.split("/")) }
}

// Each file as it must be, or the reason it is not. Nothing is written before every file passed. Pure but for the reads.
export async function checkedWeights(manifest: EmbedManifest, read: (path: string) => Promise<Uint8Array>): Promise<{ files: { path: string; bytes: Uint8Array }[] } | { error: string }> {
  const files: { path: string; bytes: Uint8Array }[] = []
  for (const file of manifest.files) {
    let bytes: Uint8Array
    try { bytes = await read(file.path) } catch (e) { return { error: `${file.path} could not be fetched: ${e instanceof Error ? e.message : "unknown"}` } }
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256) return { error: `${file.path} is not the file the manifest names (checksum mismatch)` }
    files.push({ path: file.path, bytes })
  }
  return { files }
}

// npm as Node runs it, with no shell: the npm beside this Node, or the one a `PATH` entry holds.
function npmCli(): string | undefined {
  const beside = [dirname(process.execPath), join(dirname(process.execPath), "..", "lib")]
  const onPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).flatMap((dir) => [dir, join(dir, "..", "lib")])
  for (const dir of [...beside, ...onPath]) { const cli = join(dir, "node_modules", "npm", "bin", "npm-cli.js"); if (existsSync(cli)) return cli }
  return process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath) && existsSync(process.env.npm_execpath) ? process.env.npm_execpath : undefined
}

type Library = { env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string }; pipeline(task: string, model: string, options: { dtype: string }): Promise<(texts: string[], options: { pooling: string; normalize: boolean }) => Promise<{ tolist(): number[][] }>> }

// The model as this process runs it, from the data directory alone. Nothing when it is not installed; an error when
// what is installed does not load.
export async function loadEmbedder(dataDir: string, manifest: EmbedManifest | undefined = embedInstalled(dataDir)): Promise<Embedder | undefined> {
  if (!manifest) return undefined
  const entry = nodeModule.createRequire(join(embedDir(dataDir), "package.json")).resolve(manifest.package)
  const loaded = await import(pathToFileURL(entry).href) as { default?: Library } & Partial<Library>
  const library = (loaded.default?.pipeline ? loaded.default : loaded) as Library
  // The model is read from MASP's own folder and nowhere else: the library never asks the network for it.
  library.env.allowRemoteModels = false
  library.env.allowLocalModels = true
  library.env.localModelPath = join(embedDir(dataDir), "models") + sep
  const extract = await library.pipeline("feature-extraction", manifest.model, { dtype: manifest.dtype })
  return {
    model: `${manifest.model}@${manifest.revision.slice(0, 12)}`,
    dims: manifest.dims,
    embed: async (texts) => (await extract(texts, { pooling: "mean", normalize: true })).tolist().map((row) => Float32Array.from(row)),
  }
}

export async function embedInstall(dataDir: string, options: { manifest?: EmbedManifest; registry?: string | undefined; weights?: string | undefined; log?: (line: string) => void } = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line))
  const manifest = options.manifest ?? EMBED_MANIFEST
  const dir = embedDir(dataDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "masp-embedding", private: true }) + "\n")

  // 1. The runtime, with npm alone: no compiler, no Python, and no install script of any package is run.
  const npm = npmCli()
  if (!npm) { console.error("✗ npm was not found beside this Node or on PATH. Install Node with npm, then run: masp embed install"); return 1 }
  const args = [npm, "install", "--prefix", dir, "--omit=dev", "--no-audit", "--no-fund", "--workspaces=false", "--ignore-scripts", ...(options.registry ? ["--registry", options.registry] : []), `${manifest.package}@${manifest.version}`]
  log(`Installing ${manifest.package}@${manifest.version} into ${dir} …`)
  const ran = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 900_000, windowsHide: true })
  let version: string | undefined
  try { version = (JSON.parse(readFileSync(join(dir, "node_modules", ...manifest.package.split("/"), "package.json"), "utf8")) as { version?: string }).version } catch { /* not installed */ }
  if (ran.status !== 0 || version !== manifest.version) {
    console.error(`✗ npm could not install ${manifest.package}@${manifest.version}. Search stays on words; nothing else changes.\n${(ran.stderr || ran.stdout || String(ran.error ?? "")).trim().split("\n").slice(-6).join("\n")}`)
    return 1
  }
  log(`✓ ${manifest.package}@${version}`)

  // 2. The weights, once: a file already here with the right checksum is not fetched again.
  const source = options.weights ?? EMBED_WEIGHTS
  const target = modelDir(dataDir, manifest)
  const held = (path: string) => { try { return readFileSync(join(target, ...path.split("/"))) } catch { return undefined } }
  let fetched = 0
  const checked = await checkedWeights(manifest, async (path) => {
    const here = held(path), wanted = manifest.files.find((f) => f.path === path)!
    if (here && here.length === wanted.size && sha256(here) === wanted.sha256) return here
    fetched++
    const from = weightSource(source, manifest, path)
    if ("file" in from) return readFileSync(from.file)
    const res = await fetch(from.url, { redirect: "follow", signal: AbortSignal.timeout(600_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (Number(res.headers.get("content-length") ?? 0) > wanted.size * 2) throw new Error("larger than the manifest says")
    return new Uint8Array(await res.arrayBuffer())
  })
  if ("error" in checked) { console.error(`✗ ${checked.error}. Nothing was written; search stays on words.`); return 1 }
  for (const file of checked.files) {
    const to = join(target, ...file.path.split("/"))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(`${to}.part`, file.bytes)
    renameSync(`${to}.part`, to)
  }
  log(`✓ ${manifest.model} at ${manifest.revision.slice(0, 12)}: ${checked.files.length} files, ${fetched} fetched, each checked against its SHA-256`)

  // 3. It has to load and answer here before the server is told it is there.
  try {
    const embedder = await loadEmbedder(dataDir, manifest)
    const [vector] = await embedder!.embed(["MASP rules and skills"])
    if (vector?.length !== manifest.dims) throw new Error(`the model answered with ${vector?.length ?? 0} dimensions, not ${manifest.dims}`)
  } catch (e) {
    console.error(`✗ The model was installed but did not load: ${e instanceof Error ? e.message : "unknown"}. Search stays on words.`)
    return 1
  }
  writeFileSync(`${installedFile(dataDir)}.part`, JSON.stringify(manifest, null, 2) + "\n")
  renameSync(`${installedFile(dataDir)}.part`, installedFile(dataDir))
  log(`✓ Search by meaning is installed. A running MainSpace picks it up within a minute; \`masp doctor\` says which search is in use.`)
  return 0
}

export async function embedCommand(dataDir: string, argv: string[], usage: string): Promise<number> {
  const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  if (argv[0] === "status") {
    const installed = embedInstalled(dataDir)
    console.log(installed
      ? `Search by meaning is installed: ${installed.package}@${installed.version}, ${installed.model} at ${installed.revision.slice(0, 12)} (${installed.dims} dimensions), in ${embedDir(dataDir)}. To remove it, stop MainSpace and delete that folder.`
      : "Search by meaning is not installed: rules and skills are searched by words. To install it: masp embed install")
    return 0
  }
  if (argv[0] !== "install") { console.error(usage); return 2 }
  let manifest: EmbedManifest | undefined
  const file = flag("--manifest")
  if (file) {
    let parsed
    try { parsed = EmbedManifest.safeParse(JSON.parse(readFileSync(file, "utf8"))) } catch { console.error(`✗ ${file} could not be read as JSON`); return 2 }
    if (!parsed.success) { console.error(`✗ ${file} is not a manifest: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 4).join("; ")}`); return 2 }
    manifest = parsed.data
  }
  const registry = flag("--registry"), weights = flag("--weights")
  if (registry && !/^https?:\/\/[^\s]+$/i.test(registry)) { console.error("✗ --registry takes an http(s) URL"); return 2 }
  return embedInstall(dataDir, { ...(manifest ? { manifest } : {}), registry, weights })
}
