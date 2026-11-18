import { expect, it } from "vitest"
import { deliveryOf, type DeliveryFacts } from "../src/services/dispatch.js"

// LLD 12 §9.5: the receipt per recipient.
const base: DeliveryFacts = { handle: "@x", platform: "claude-code", online: true, inTurn: false, waiting: false, withinRoomLimit: true, cache: undefined }
const cold = { warm: false, warm_until: 1, ttl_s: 300, cold_cost: 300_000 }

it("says delivered, will_wake or held with its reason", () => {
  expect(deliveryOf({ ...base, waiting: true }, 50_000)).toEqual({ to: "@x", state: "delivered" })
  expect(deliveryOf({ ...base, online: false }, 50_000)).toEqual({ to: "@x", state: "held", reason: "not_running" })
  expect(deliveryOf({ ...base, withinRoomLimit: false }, 50_000)).toEqual({ to: "@x", state: "held", reason: "wake_limit" })
  expect(deliveryOf({ ...base, platform: "opencode", cache: cold }, 50_000)).toEqual({ to: "@x", state: "held", reason: "cold" })
  expect(deliveryOf({ ...base, platform: "opencode" }, 50_000)).toEqual({ to: "@x", state: "will_wake" })
  expect(deliveryOf({ ...base, inTurn: true }, 50_000)).toEqual({ to: "@x", state: "will_wake" })
  expect(deliveryOf(base, 50_000)).toEqual({ to: "@x", state: "held", reason: "idle_host" })
})
