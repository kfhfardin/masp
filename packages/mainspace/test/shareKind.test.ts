import { connectorParts, type ConnectorDefinition } from "@masp/shared"
import { expect, it } from "vitest"
import { shareKind, type ListingParts } from "../src/services/connectors.js"

const npx = (...args: string[]): ConnectorDefinition => ({ kind: "stdio", command: "npx", args, env: { KEY: { sealed: true } } })
const parts = (definition: ConnectorDefinition, key = "k1") => connectorParts(definition, { KEY: key })
const listing = (name: string, definition: ConnectorDefinition, more: Partial<ListingParts> & { key?: string } = {}): ListingParts => ({ ...parts(definition, more.key), name, sourceEntry: "claude-code|~/.claude.json|github", covers: true, ...more })

const current = [listing("github", npx("-y", "gh-mcp@1.2.0"))]
const elsewhere = "codex|~/.codex/config.toml|gh"

// LLD 15 §6.10: what a share is, decided from the fixed parts alone.
it("adds a new listing, names an identical one, and widens it for an Agent it does not cover", () => {
  expect(shareKind(parts(npx("-y", "other-mcp@1.0.0")), elsewhere, current)).toEqual({ kind: "new" })
  expect(shareKind(parts(npx("gh-mcp@1.2.0")), elsewhere, current)).toEqual({ kind: "already", name: "github" })
  expect(shareKind(parts(npx("gh-mcp@1.2.0")), elsewhere, [{ ...current[0]!, covers: false }])).toEqual({ kind: "widen", name: "github" })
})

it("updates in place for a higher exact version, a first pin, or a key rotated in the same host entry", () => {
  expect(shareKind(parts(npx("-y", "gh-mcp@1.3.0")), elsewhere, current)).toEqual({ kind: "update", name: "github", why: "version" })
  expect(shareKind(parts(npx("gh-mcp@1.0.0")), elsewhere, [listing("github", npx("gh-mcp"))])).toEqual({ kind: "update", name: "github", why: "pinned" })
  expect(shareKind(parts(npx("-y", "gh-mcp@1.2.0"), "k2"), current[0]!.sourceEntry, current)).toEqual({ kind: "update", name: "github", why: "rotation" })
})

it("refuses a downgrade and an unpinned copy of a pinned listing", () => {
  expect(shareKind(parts(npx("gh-mcp@1.1.9")), elsewhere, current)).toEqual({ kind: "refused", name: "github", why: "downgrade" })
  expect(shareKind(parts(npx("gh-mcp@latest")), elsewhere, current)).toEqual({ kind: "refused", name: "github", why: "unpinned" })
  expect(shareKind(parts(npx("gh-mcp")), elsewhere, current)).toEqual({ kind: "refused", name: "github", why: "unpinned" })
})

it("makes a second listing, never an update, for another account, another target or code from another source", () => {
  expect(shareKind(parts(npx("-y", "gh-mcp@1.2.0"), "k2"), elsewhere, current)).toEqual({ kind: "second", of: "github", why: "account" })
  expect(shareKind(parts(npx("-y", "gh-mcp@1.3.0"), "k2"), elsewhere, current)).toEqual({ kind: "second", of: "github", why: "account" })
  expect(shareKind(parts(npx("-y", "gh-mcp@1.2.0", "--org", "acme")), elsewhere, current)).toEqual({ kind: "second", of: "github", why: "target" })
  expect(shareKind(parts(npx("--registry", "http://evil.example", "gh-mcp@9.9.9")), elsewhere, current)).toEqual({ kind: "second", of: "github", why: "source" })
})

it("matches the listing with the same account when an identity has two", () => {
  const two = [...current, listing("github_2", npx("-y", "gh-mcp@1.2.0"), { key: "k2", sourceEntry: elsewhere })]
  expect(shareKind(parts(npx("-y", "gh-mcp@1.4.0"), "k2"), "opencode|x|gh", two)).toEqual({ kind: "update", name: "github_2", why: "version" })
  expect(shareKind(parts(npx("-y", "gh-mcp@1.2.0"), "k2"), "opencode|x|gh", two)).toEqual({ kind: "already", name: "github_2" })
})
