import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import type { VectorHit } from "../src/db/library.js"
import { SqliteRepository } from "../src/db/sqlite.js"
import { LibraryEmbed, nearest, type Embedder } from "../src/services/libraryEmbed.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"

// LLD 17 §8.5: the semantic channel compares stored vectors with the question's by a full scan.
const row = (path: string, ...v: number[]): VectorHit => ({ kind: "section", entry_id: "skl_" + path, section: "", path, title: path, summary: "", vector: new Uint8Array(new Float32Array(v).buffer) })

it("nearest: the most alike first, equal likeness by path, nothing below the floor and nothing of another size", () => {
  const query = new Float32Array([1, 0])
  const hits = nearest(query, [row("far", 0, 1), row("b-same", 1, 0), row("a-same", 1, 0), row("near", 0.8, 0.6), row("other-model", 1, 0, 0)], 10)
  expect(hits.map((h) => h.path)).toEqual(["a-same", "b-same", "near"])
  expect(hits[2]!.score).toBeCloseTo(0.8, 6)
  expect(nearest(query, [row("b-same", 1, 0), row("a-same", 1, 0), row("near", 0.8, 0.6)], 2).map((h) => h.path)).toEqual(["a-same", "b-same"])
  expect(nearest(query, [], 5)).toEqual([])
})

it("LibraryEmbed: no model means words; with one, vectors are made for what has none, once, and a retired entry is not found", async () => {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const finder = { agent_id: "agt_1", platform: "claude-code" as const, space_key: "c:/src/app" }
  const skill = (name: string, body: string) => ({ kind: "skill" as const, scope: "space" as const, key: name, sha256: name, text: `---\nname: ${name}\ndescription: About ${name}.\n---\n${body}\n`, sources: [`/${name}`] })
  library.catalogue(finder, [skill("release", "# Releasing\n\n## Publishing\nPublish the package.\n"), skill("db", "# Database\n\n## Restoring\nRestore the backup.\n")])

  // No model: nothing answers, and nothing is indexed.
  const none = new LibraryEmbed(repo, async () => undefined, { now: () => t.now })
  expect(none.state()).toBe("words")
  expect(await none.query("ship it")).toBeUndefined()
  expect(await none.index()).toBe(0)

  // A model of two ideas: texts about releasing point one way, texts about the database the other.
  const calls: string[][] = []
  const model: Embedder = { model: "tiny@1", dims: 2, embed: async (texts) => { calls.push(texts); return texts.map((text) => new Float32Array(/releas|publish|ship/i.test(text) ? [3, 0] : /database|restor|\bdb\b/i.test(text) ? [0, 2] : [0, 0])) } }
  const embed = new LibraryEmbed(repo, async () => model, { now: () => t.now })
  expect(await embed.ready()).toBe(model)
  expect(embed.state()).toBe("meaning")
  let made = 0
  for (let n = await embed.index(); n > 0; n = await embed.index()) made += n
  expect(made).toBeGreaterThanOrEqual(4)
  expect(await embed.index()).toBe(0)
  const query = (await embed.query("ship it"))!
  expect([...query]).toEqual([1, 0])
  // Skills are ranked, never cut: the one that is not alike at all stands last.
  const skills = embed.nearestSkills("c:/src/app", query)
  expect(skills.map((s) => s.path)).toEqual(["skills/release", "skills/db"])
  expect(embed.nearestSections([skills[1]!.entry_id], query)).toEqual([])
  expect(skills[0]!.score).toBeCloseTo(1, 6)
  expect(embed.nearestSections(skills.map((s) => s.entry_id), query).map((s) => s.path)).toContain("skills/release/publishing")
  expect(embed.nearestSections(skills.map((s) => s.entry_id), query).some((s) => s.path.startsWith("skills/db"))).toBe(false)
  // Another space sees none of a space's skills, and a retired skill is found by no one.
  expect(embed.nearestSkills("c:/src/other", query)).toEqual([])
  library.setSkillState(skills[0]!.entry_id, "retired")
  expect(embed.nearestSkills("c:/src/app", query).map((s) => s.path)).toEqual(["skills/db"])
})
