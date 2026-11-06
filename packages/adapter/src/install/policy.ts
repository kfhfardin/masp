import { hostSupport, type Platform } from "@masp/shared"
export type HostEvidence = { detected: boolean; version?: string; active: boolean }
export function isDowngrade(current: string, target: string): boolean {
  const a = current.split("-", 1)[0]!.split(".").map(Number)
  const b = target.split("-", 1)[0]!.split(".").map(Number)
  if (a.length !== 3 || a.some(n => !Number.isSafeInteger(n))) throw new Error("Unknown installed release version")
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!
  if (!current.includes("-") && target.includes("-")) return true
  if (current.includes("-") && !target.includes("-")) return false
  return current.localeCompare(target, "en", { numeric: true }) > 0
}
// The same policy for every host (`hostSupport`): any version from the host's floor on is configured, including a
// prerelease; an older one, or one past the host's ceiling (Codex: a newer major than its newest tested engine), is
// `incompatible`, and an unreadable one `version_unknown`.
export function planHost(evidence: HostEvidence, platform: Platform, excluded: boolean, drift: boolean): string {
  if (excluded) return "disabled"
  if (!evidence.detected) return "not_installed"
  if (drift) return "config_conflict"
  const support = hostSupport(platform, evidence.version)
  if (support === "unknown") return "version_unknown"
  if (support === "unsupported" || support === "beyond") return "incompatible"
  return evidence.active ? "ready_to_configure" : "configured_pending_activation"
}
