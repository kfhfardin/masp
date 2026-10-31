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
export function planHost(evidence: HostEvidence, minimum: string, maximumMajor: number, excluded: boolean, drift: boolean): string {
  if (excluded) return "disabled"
  if (!evidence.detected) return "not_installed"
  if (drift) return "config_conflict"
  if (!evidence.version) return "version_unknown"
  const actual = evidence.version.split(".").map(Number)
  const required = minimum.split(".").map(Number)
  if (actual.length !== 3 || actual.some(v => !Number.isInteger(v) || v < 0)) return "version_unknown"
  if (actual[0]! > maximumMajor) return "incompatible"
  for (let i = 0; i < 3; i++) {
    if (actual[i]! < required[i]!) return "incompatible"
    if (actual[i]! > required[i]!) break
  }
  return evidence.active ? "ready_to_configure" : "configured_pending_activation"
}
