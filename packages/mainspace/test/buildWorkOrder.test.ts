import { expect, it } from "vitest"
import { WORK_ORDER_MAX_CHARS, WORK_ORDER_MAX_ITEMS, parseWorkOrder, renderWorkOrder } from "@masp/shared"
import { buildWorkOrder, closesItem, type OrderItem } from "../src/services/port.js"

// LLD 16 §7.5: the thread's open items as one order of a fixed shape, and the rule that closes an item. Pure.
const item = (no: number, over: Partial<OrderItem> = {}): OrderItem => ({ id: `pit_${no}`, no, kind: "answer", from: "@asker", room: "Review", subspace_id: "sub_1", need: `need ${no}`, port_gave: null, due: null, state: "open", created_at: 1000 + no, ...over })

it("orders the new items, those with a due time first, and counts the earlier ones without repeating them", () => {
  const order = buildWorkOrder([item(1), item(2, { due: Date.UTC(2026, 11, 11, 10, 40) }), item(3, { state: "ordered" }), item(4, { due: Date.UTC(2026, 11, 11, 9, 5), kind: "do", port_gave: "said it is with you" }), item(5, { state: "in_progress" })], 7)
  expect(order.items.map((i) => [i.id, i.due])).toEqual([["w4", "09:05"], ["w2", "10:40"], ["w1", null]])
  expect(order).toMatchObject({ order: 7, open_before: 2, more: 0 })
  // The same items give the same text, and the text parses back to the order.
  const text = renderWorkOrder(order)
  expect(renderWorkOrder(buildWorkOrder([item(4, { due: Date.UTC(2026, 11, 11, 9, 5), kind: "do", port_gave: "said it is with you" }), item(5, { state: "in_progress" }), item(2, { due: Date.UTC(2026, 11, 11, 10, 40) }), item(3, { state: "ordered" }), item(1)], 7))).toBe(text)
  expect(parseWorkOrder(`a notice before\n\n${text}`)).toEqual(order)
  expect(text.indexOf('"id":"w4","kind":"do","from":"@asker","room":"Review","subspace_id":"sub_1","need":"need 4","port_gave":"said it is with you","due":"09:05"')).toBeGreaterThan(0)
  expect(text).not.toContain("need 3")
})

it("stops at ten items and at the character cap, and says how many more there are", () => {
  const many = buildWorkOrder(Array.from({ length: 14 }, (_, i) => item(i + 1)), 1)
  expect(many.items).toHaveLength(WORK_ORDER_MAX_ITEMS)
  expect(many.more).toBe(4)
  const long = buildWorkOrder(Array.from({ length: 10 }, (_, i) => item(i + 1, { need: "x".repeat(200), port_gave: "y".repeat(120) })), 1)
  expect(renderWorkOrder(long).length).toBeLessThanOrEqual(WORK_ORDER_MAX_CHARS)
  expect(long.items.length).toBeLessThan(10)
  expect(long.items.length + long.more).toBe(10)
  expect(buildWorkOrder([], 3)).toEqual({ order: 3, items: [], open_before: 0, more: 0 })
})

it("closes an item at a reply, but a do item only after work in the turn or while the thread named it", () => {
  expect(closesItem({ kind: "decide", no: 2 }, undefined)).toBe(true)
  expect(closesItem({ kind: "answer", no: 2 }, { work_steps: 0, doing: null })).toBe(true)
  expect(closesItem({ kind: "do", no: 2 }, undefined)).toBe(false)
  expect(closesItem({ kind: "do", no: 2 }, { work_steps: 0, doing: null })).toBe(false)
  expect(closesItem({ kind: "do", no: 2 }, { work_steps: 1, doing: null })).toBe(true)
  expect(closesItem({ kind: "do", no: 2 }, { work_steps: 0, doing: "w2" })).toBe(true)
  expect(closesItem({ kind: "do", no: 2 }, { work_steps: 0, doing: "w3" })).toBe(false)
})
