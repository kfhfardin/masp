import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

it("migrate can run again on a database whose vault holds a replaced secret, so the server can restart", () => {
  const f = fixture(undefined, { selfSpaces: true })
  try {
    const self = f.rooms.resolveSelf(f.a).id
    f.rooms.secretPut(self, { agent_id: f.a, name: "github_pat", value: "first", for: "*" })
    f.rooms.secretPut(self, { agent_id: f.a, name: "github_pat", value: "second", for: "*" })   // retires the first, keeps both rows
    expect(f.repo.listSecrets(self).filter((s) => s.name === "github_pat")).toHaveLength(2)
    expect(() => f.repo.migrate()).not.toThrow()
    expect(() => f.repo.migrate()).not.toThrow()
    expect(f.repo.listSecrets(self).filter((s) => s.name === "github_pat")).toHaveLength(2)
  } finally { f.repo.close() }
})
