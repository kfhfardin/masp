import type { Identity } from "./auth.js"

// Privacy P1: a host session title is metadata the host derives from the user's first prompt, so it can say what the
// user asked. Agents see titles (their context, their tools); the MainSpace owner, an anonymous caller and the
// dashboard see the handle and the Agent's own summary, never the title.
export type Viewer = "agent" | "owner"

// Agent-side is an Agent's call token or a platform adapter credential (with or without a bound Agent). Everything
// else, the owner's key or cookie and anonymous calls, is the owner's side.
export const viewerOf = (who: Identity | undefined): Viewer => (who?.kind === "agent" || who?.kind === "adapter" ? "agent" : "owner")

export function forViewer<T extends { title: string | null }>(view: T, viewer: Viewer): T {
  return viewer === "agent" || view.title === null ? view : { ...view, title: null }
}
