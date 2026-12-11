import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.3 (owner 2026-12-11, I98 approved), on every host. The adapter records what a thread does in its turn, from the
// host's own hooks, events or records, with no model: each step's kind and target, and the text the model wrote. The
// thread's Port is given it in its brief. The user's own words are not in it, a credential-like value is dropped, the
// thread is not shown it, and nothing of it reaches the owner. (Cutting a full trail with no model is foldTrail's unit
// test; a real model answering "why" from the trail is spike evidence, not this test's.)
const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6"

for (const h of harnesses) it.skipIf(!h.available())(`I98 [${h.platform}]: a thread's steps and what it wrote reach its Port as a trail, with no user words and no credential`, async () => {
  const c = await openCase(h, ["I98 asker", "I98 thread"])
  try {
    const B = c.agents[1]!
    const pair = await c.room(0, 1, "I98 pair")

    // The thread works: its user prompts it, it takes two steps, and the turn ends.
    await c.rig.prompt(c.sessions[1]!, "user-private-words-5521: fix the retry")
    await c.rig.toolStep(c.sessions[1]!, "command", "npm test -- retry")
    await c.rig.toolStep(c.sessions[1]!, "command", `curl -H ${TOKEN} example.test`)
    if (h.activeHookDelivery) await c.rig.finishTurn(c.sessions[1]!)

    // Another Agent asks; the Port's brief carries the trail.
    expect(await c.say(0, pair, `why did you run the retry tests? [[port:call masp_subspace_say {"subspace_id":"$room","text":"I98: to check the retry change."}]]`)).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()
    const run = c.rig.portRuns().filter((r) => r.kind === "port").at(-1)!
    const trail = run.prompt.slice(run.prompt.indexOf("## The trail"), run.prompt.indexOf("## The rooms"))
    expect(trail).toContain("Recent steps and what the thread wrote")
    expect(trail).toMatch(/\d\d:\d\d command [^\n]*npm test -- retry/)
    expect(trail).toMatch(/\d\d:\d\d turn (started|ended)/)
    expect(trail).toMatch(/\d\d:\d\d said: [^\n]*Took the step\./)
    // A credential-like value never reaches the trail, and neither do the user's words.
    expect(run.prompt).not.toContain(TOKEN)
    expect(trail).toContain("[removed]")
    expect(run.prompt).not.toContain("user-private-words-5521")

    // The thread is not shown its own trail, and its next prompt gains nothing from it.
    const self = await c.rig.callTool(c.sessions[1]!, "masp_subspace_read", { subspace_id: "self" })
    expect(JSON.stringify(self)).not.toContain("trail_")
    expect(JSON.stringify(self)).not.toContain("npm test -- retry")
    const block = await c.rig.prompt(c.sessions[1]!, "anything new?")
    expect((block ?? "") + (await c.rig.modelInputs(c.sessions[1]!)).join("\n")).not.toContain("npm test -- retry")

    // The owner sees no trail content anywhere: not in the events, not in the Port overview.
    const owner = JSON.stringify([(await asOwner(c.base, "/v1/events?limit=500")).body, (await asOwner(c.base, "/v1/port/overview")).body])
    expect(owner).not.toContain("npm test -- retry")
    expect(owner).not.toContain("Took the step")
  } finally { await c.close() }
}, 300_000)
