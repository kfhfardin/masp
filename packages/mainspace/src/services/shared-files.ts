export interface SharedFileReference { label: string; path: string }

// Only explicit whole-line references are indexed; prose containing a path is not a file share.
export function fileReferences(text: string): SharedFileReference[] {
  const files: SharedFileReference[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:(.+?):\s+)?((?:[a-z]:[\\/]|\/(?!\/)).+)$/i)
    if (!match) continue
    const path = match[2]!.trim()
    if (/[\x00-\x1f\x7f]/.test(path) || path.startsWith("/dev/")) continue
    files.push({ label: match[1]?.trim() || path.split(/[\\/]/).at(-1) || "File", path })
  }
  return files
}
