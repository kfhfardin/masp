export interface SharedFileReference { label: string; path: string }

// Only explicit whole-line references are indexed; prose containing a path is not a file share.
export function fileReferences(text: string): SharedFileReference[] {
  const files: SharedFileReference[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:(.+?):\s+)?((?:[a-z]:[\\/]|\/(?!\/)).+)$/i)
    if (!match) continue
    const path = match[2]!.trim()
    // A label is a name, not a path, and a path has none of the characters a file name cannot hold: a prose line that
    // happens to contain a slash ("2. src/a.ts: /v1/x does y; then z") is not a share.
    if (/[/\\]/.test(match[1] ?? "")) continue
    if (/\s/.test(path) && !/\.[a-z0-9]{1,10}$/i.test(path)) continue          // spaces are fine in a named file, not in a sentence
    if (/[\x00-\x1f\x7f;<>"|?*]/.test(path) || path.includes("://") || path.startsWith("/dev/")) continue
    files.push({ label: match[1]?.trim() || path.split(/[\\/]/).at(-1) || "File", path })
  }
  return files
}
