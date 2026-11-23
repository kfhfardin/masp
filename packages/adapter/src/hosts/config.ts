import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import type { Platform } from "../catalog.js"
import { patchOpenCode } from "./opencode.js"
import { patchClaude } from "./claude.js"
import { patchCodex, type CodexEnrollment } from "./codex.js"

export type Document = Record<string, unknown>
export function parseConfig(text: string): Document {
  const errors: ParseError[] = []
  const result: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid host configuration; no changes applied")
  return result as Document
}
export function edit(text: string, path: (string | number)[], value: unknown): string {
  let current: unknown = parseConfig(text)
  for (const part of path) current = current !== null && typeof current === "object" ? (current as Record<string | number, unknown>)[part] : undefined
  if (JSON.stringify(current) === JSON.stringify(value)) return text
  return applyEdits(text, modify(text, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }))
}
export interface HostConfigOptions { data: string; server: string; plugin: string; launcher: string; node: string; transport: "http" | "relay"; remove?: boolean; previousPlugin?: string; codex?: CodexEnrollment; codexCompact?: number; codexCompactPrevious?: number; permissions?: "standing" | "ask"; codexApprovalPrevious?: boolean }
export function patchHostConfig(platform: Platform, text: string | undefined, options: HostConfigOptions, kind: "settings" | "mcp" | "hooks" = "settings"): string {
  if (platform === "codex") return patchCodex(text ?? "", options, kind === "hooks")
  const source = text?.trim() ? text : "{}\n"
  parseConfig(source)
  return platform === "opencode" ? patchOpenCode(source, options) : patchClaude(source, options, kind === "mcp" ? "mcp" : "settings")
}
