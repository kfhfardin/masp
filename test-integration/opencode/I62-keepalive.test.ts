import { afterAll, beforeAll, expect, it } from "vitest"
import { KEEPALIVE_TEXT } from "@masp/adapter-core"
import { findOpenCode } from "../helpers/opencode.js"
import { waitFor } from "../helpers/server.js"
import { LIFE_MS, idleEnv, messagesOf, sleep, startIdleRig, type IdleRig } from "../helpers/idle.js"

// LLD 13 §6.1 on the real host, with the close-out off so only keep-alives are planned: one keep-alive per idle period,
// sent at the warm deadline, before the cache lifetime ends; its model request is the previous request with the reply and
// one message appended (the cache prefix holds); a new idle period after a user prompt gets its own; a small context, a
// subagent and a turn that failed get none.
const skip = !findOpenCode()
let rig: IdleRig

beforeAll(async () => { if (!skip) rig = await startIdleRig(idleEnv({ MASP_CLOSEOUT: "off" })) }, 120_000)
afterAll(async () => { if (!skip) await rig.stop() })

it.skipIf(skip)("I62: one keep-alive per idle period, appended at the tail; none for a small context, a subagent or a failed turn", async () => {
  const main = await rig.session("I62 main")
  const small = await rig.session("I62 small"); rig.small.add(small.agentID)
  const child = await rig.session("I62 child", main.id)
  const failed = await rig.session("I62 failed")
  rig.oc.failModel(failed.agentID, "I62 fail now")

  await rig.prompt(failed.id, "I62 work before the failure")
  await rig.prompt(main.id, "I62 first work")
  const endedAt = Date.now()
  await rig.prompt(small.id, "I62 small work")
  await rig.prompt(child.id, "I62 child work")
  // The user prompt cancels this session's planned keep-alive; the turn then fails, so nothing is planned again.
  await rig.prompt(failed.id, "I62 fail now")

  await waitFor(async () => rig.requestsOf(main.agentID, KEEPALIVE_TEXT).length > 0, 30_000, "the keep-alive request")
  const keptAt = Date.now()
  // At the warm deadline (10 s), before the cache lifetime ends (warm until 30 s after the last request).
  expect(keptAt - endedAt).toBeGreaterThanOrEqual(LIFE_MS - 1_000)
  expect(keptAt - endedAt).toBeLessThan(30_000)

  // The keep-alive request is the previous request plus the reply and the one appended message.
  const primary = rig.requestsOf(main.agentID)
  const keep = primary.findIndex(b => b.includes(KEEPALIVE_TEXT))
  const previous = messagesOf(primary[keep - 1]!), current = messagesOf(primary[keep]!)
  expect(current.slice(0, previous.length)).toEqual(previous)
  expect(current.length - previous.length).toBeLessThanOrEqual(2)
  expect(JSON.stringify(current.slice(previous.length))).toContain("MASP keep-alive")
  await waitFor(async () => (await rig.events(main.agentID, "agent.kept_warm")).some(e => e.outcome === "done"), 15_000, "kept_warm done")

  // Exactly one in this idle period: the next deadline would fall outside the window.
  await sleep(20_000)
  expect(rig.requestsOf(main.agentID, KEEPALIVE_TEXT)).toHaveLength(1)
  for (const s of [small, child, failed]) {
    expect(rig.requestsOf(s.agentID, KEEPALIVE_TEXT), s.id).toHaveLength(0)
    expect(await rig.events(s.agentID, "agent.kept_warm"), s.id).toEqual([])
  }

  // A user prompt starts a new idle period, which gets its own keep-alive.
  await rig.prompt(main.id, "I62 second work")
  await waitFor(async () => rig.oc.modelRequests().filter(b => b.includes(main.agentID) && b.includes("I62 second work") && b.split(KEEPALIVE_TEXT).length > 2).length > 0, 30_000, "the second keep-alive")
  await waitFor(async () => (await rig.events(main.agentID, "agent.kept_warm")).filter(e => e.outcome === "done").length === 2, 15_000, "two kept_warm events")
}, 180_000)
