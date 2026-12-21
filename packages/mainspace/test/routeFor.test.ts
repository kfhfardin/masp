import { expect, it } from "vitest"
import { routeFor, type RouteFacts } from "../src/services/port.js"

// LLD 16 §7.1: where a new dispatch for an Agent goes. Pure.
const idle: RouteFacts = { enabled: true, workerAlive: true, kind: "message", messageKind: "say", via: null, continuous: false, waiting: false, steerable: false, explicit: true, severe: false, answering: false, portRun: 0, reask: false, wakeAsked: false, extreme: false }

it("sends an explicit ask to an idle thread to its Port, and leaves a thread that is reading or steerable alone", () => {
  expect(routeFor(idle)).toBe("port")
  expect(routeFor({ ...idle, waiting: true })).toBe("direct")
  expect(routeFor({ ...idle, steerable: true })).toBe("direct")
  // An answer to what the thread itself asked goes to the thread.
  expect(routeFor({ ...idle, answering: true })).toBe("direct")
  // Invitations and requests to join go to the Port whoever they name.
  expect(routeFor({ ...idle, kind: "invitation", messageKind: null, explicit: false })).toBe("port")
  expect(routeFor({ ...idle, kind: "request", messageKind: null, explicit: false })).toBe("port")
})

it("holds a general sweep for the next turn unless it is severe, and keeps a Port's message away from threads", () => {
  expect(routeFor({ ...idle, explicit: false })).toBe("sweep")
  expect(routeFor({ ...idle, explicit: false, severe: true })).toBe("port")
  expect(routeFor({ ...idle, explicit: false, via: "port" })).toBe("port")
  // Two Ports alone stop after four messages in a row: the fifth waits for its thread.
  expect(routeFor({ ...idle, via: "port", portRun: 4 })).toBe("port")
  expect(routeFor({ ...idle, via: "port", portRun: 5 })).toBe("sweep")
})

it("follows the rules without a Port when it is off, when no worker is there, in a continuous room, and for what is not a said message", () => {
  expect(routeFor({ ...idle, enabled: false })).toBe("direct")
  expect(routeFor({ ...idle, workerAlive: false })).toBe("direct")
  expect(routeFor({ ...idle, continuous: true })).toBe("direct")
  expect(routeFor({ ...idle, messageKind: "field" })).toBe("direct")
  expect(routeFor({ ...idle, messageKind: "system" })).toBe("direct")
  expect(routeFor({ ...idle, kind: "other" })).toBe("direct")
})

it("sends an ask again after the Port answered to the thread itself, but never one a Port wrote", () => {
  expect(routeFor({ ...idle, reask: true })).toBe("thread")
  expect(routeFor({ ...idle, reask: true, via: "port" })).toBe("port")
  expect(routeFor({ ...idle, reask: true, explicit: false })).toBe("sweep")
  expect(routeFor({ ...idle, reask: true, waiting: true })).toBe("direct")
  // §7.1: the sender asked for the thread itself (`wake: true`): no Port job; never from a Port, never without naming it.
  expect(routeFor({ ...idle, wakeAsked: true })).toBe("thread")
  expect(routeFor({ ...idle, wakeAsked: true, via: "port" })).toBe("port")
  expect(routeFor({ ...idle, wakeAsked: true, explicit: false })).toBe("sweep")
  expect(routeFor({ ...idle, wakeAsked: true, workerAlive: false })).toBe("direct")
  // A message that answers what the thread asked and also says wake: true is still for the thread itself, now: an answer
  // alone would wait for the thread's own next prompt.
  expect(routeFor({ ...idle, answering: true, wakeAsked: true })).toBe("thread")
  expect(routeFor({ ...idle, answering: true, wakeAsked: true, via: "port" })).toBe("direct")
  expect(routeFor({ ...idle, answering: true, wakeAsked: true, explicit: false })).toBe("direct")
  expect(routeFor({ ...idle, wakeAsked: true, waiting: true })).toBe("direct")
  // On a host that steers, wake: true still makes the item: the work order is what is handed into the running turn.
  expect(routeFor({ ...idle, wakeAsked: true, steerable: true })).toBe("thread")
  expect(routeFor({ ...idle, steerable: true, workerAlive: false, wakeAsked: true })).toBe("direct")
})

it("sends an extreme ask that names the thread to the thread itself, like wake: true, and never one a Port wrote", () => {
  expect(routeFor({ ...idle, extreme: true })).toBe("thread")
  expect(routeFor({ ...idle, extreme: true, answering: true })).toBe("thread")
  expect(routeFor({ ...idle, extreme: true, steerable: true })).toBe("thread")
  // It is for one agent: a message to everyone is not an extreme ask, whatever its first line.
  expect(routeFor({ ...idle, extreme: true, explicit: false })).toBe("sweep")
  expect(routeFor({ ...idle, extreme: true, via: "port" })).toBe("port")
  // A thread that is reading the room has it already.
  expect(routeFor({ ...idle, extreme: true, waiting: true })).toBe("direct")
})
