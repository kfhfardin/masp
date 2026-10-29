import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

export interface PluginEntryOptions {
  pluginPath: string
  server: string
}

const MASP_PACKAGE_NAMES = new Set(["opencode-masp", "@kfhfardin/opencode-masp"])
const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }

type PluginEntry = string | { package?: string; options?: Record<string, unknown> }

function isMaspEntry(entry: PluginEntry, pluginPath: string): boolean {
  const pkg = typeof entry === "string" ? entry : entry.package ?? ""
  const base = pkg.replace(/@[\d.^~*xX-]+$/, "")
  if (MASP_PACKAGE_NAMES.has(base)) return true
  // Ours by path: the current install dir (~/.masp/opencode) or the 0.1–0.3 one (~/.masp/plugin), so an upgrade replaces in place.
  return normalizePath(base) === normalizePath(pluginPath) || /[\\/]\.masp[\\/](opencode|plugin)\/?$/.test(base.replace(/\\/g, "/"))
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
}

// Returns the new text of opencode.jsonc with exactly one MASP plugin entry, leaving every other byte as it was
// (comments, trailing commas, other plugins, mcp servers). An empty or missing file becomes a minimal document.
export function upsertOpenCodeConfig(text: string | undefined, opts: PluginEntryOptions): string {
  const pluginPath = opts.pluginPath.replace(/\\/g, "/")
  const entry = { package: pluginPath, options: { server: opts.server } }

  if (!text || text.trim() === "") {
    return JSON.stringify({ $schema: "https://opencode.ai/config.json", plugins: [entry] }, null, 2) + "\n"
  }

  const errors: ParseError[] = []
  const doc = parse(text, errors, { allowTrailingComma: true }) as { plugins?: PluginEntry[] } | undefined
  if (errors.length > 0 || doc === undefined || typeof doc !== "object") {
    throw new Error("opencode.jsonc could not be parsed; fix it by hand or move it aside and run setup again")
  }

  const plugins = Array.isArray(doc.plugins) ? doc.plugins : undefined
  if (!plugins) {
    return applyEdits(text, modify(text, ["plugins"], [entry], FORMAT))
  }
  const index = plugins.findIndex((p) => isMaspEntry(p, pluginPath))
  if (index >= 0) {
    return applyEdits(text, modify(text, ["plugins", index], entry, FORMAT))
  }
  return applyEdits(text, modify(text, ["plugins", plugins.length], entry, { ...FORMAT, isArrayInsertion: true }))
}

// The MASP entry currently in the file, if any, for doctor.
export function findMaspEntry(text: string): { package: string; server?: string } | undefined {
  const doc = parse(text, [], { allowTrailingComma: true }) as { plugins?: PluginEntry[] } | undefined
  const entry = doc?.plugins?.find((p) => isMaspEntry(p, ""))
  if (!entry) return undefined
  if (typeof entry === "string") return { package: entry }
  const server = entry.options?.server
  return { package: entry.package ?? "", ...(typeof server === "string" ? { server } : {}) }
}
