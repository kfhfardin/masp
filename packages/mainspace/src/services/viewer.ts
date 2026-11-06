import type { Identity } from "./auth.js"

// Privacy P1: a host session title is metadata the host derives from the user's first prompt, so it can say what the
// user asked. Agents see it (their context, their tools); the MainSpace owner, an anonymous caller and the dashboard
// do not. A title the Agent set itself with masp_describe is its own words about its work, like its summary, and is
// shown to everyone.
export type Viewer = "agent" | "owner"

// Agent-side is an Agent's call token or a platform adapter credential (with or without a bound Agent). Everything
// else, the owner's key or cookie and anonymous calls, is the owner's side.
export const viewerOf = (who: Identity | undefined): Viewer => (who?.kind === "agent" || who?.kind === "adapter" ? "agent" : "owner")

export function forViewer<T extends { title: string | null; title_source?: "agent" | "host" | null | undefined }>(view: T, viewer: Viewer): T {
  return viewer === "agent" || view.title_source !== "host" ? view : { ...view, title: null, title_source: null }
}
