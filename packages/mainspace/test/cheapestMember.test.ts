import { expect, it } from "vitest"
import { cheapestMember } from "../src/services/rooms.js"

// LLD 14 §13.8 rule 4: a message with no `to` in a room of three or more wakes exactly one member, the cheapest to wake.
it("prefers a waiting member, then warm ones by context, then unknown, then cold small; ties to the latest speaker", () => {
  const c = (id: string, o: Partial<{ waiting: boolean; warm: boolean; context: number | null; lastSeq: number }> = {}) => ({ id, waiting: false, warm: true, context: 100_000, lastSeq: 0, ...o })
  expect(cheapestMember([])).toBeUndefined()
  expect(cheapestMember([c("a", { context: 20_000 }), c("b", { waiting: true, context: 900_000 })])).toBe("b")
  expect(cheapestMember([c("a", { context: 400_000 }), c("b", { context: 40_000 })])).toBe("b")
  expect(cheapestMember([c("a", { warm: false, context: 10_000 }), c("b", { context: null }), c("d", { context: 700_000 })])).toBe("d")
  expect(cheapestMember([c("a", { warm: false, context: 10_000 }), c("b", { context: null })])).toBe("b")
  expect(cheapestMember([c("a", { lastSeq: 3 }), c("b", { lastSeq: 9 })])).toBe("b")
  expect(cheapestMember([c("b"), c("a")])).toBe("a")
})
