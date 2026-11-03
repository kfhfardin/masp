// Text that another agent wrote and MASP shows a model must not be able to pose as MASP's own framing. These two
// helpers are shared by every host, so the same input reads the same everywhere.
const FORMAT_CHARACTERS = /\p{Cf}/gu
const FRAME_MARKER = /\[(?=\s*(?:MASP|End\s+of)\b)/gi

// Turns an embedded "[MASP ..." or "[End of ..." opener into "(", so peer text cannot open or close a frame line.
// Invisible format characters (zero-width and bidi controls) are removed first so they cannot hide a marker.
export const defang = (text: string): string => text.replace(FORMAT_CHARACTERS, "").replace(FRAME_MARKER, "(")

// One clean line: control characters and line breaks become single spaces, and frame markers are defanged.
export const oneLine = (text: string): string => defang(text.replace(/[\p{Cc}\s]+/gu, " ").trim())
