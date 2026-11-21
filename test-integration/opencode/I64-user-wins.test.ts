import { afterAll, beforeAll, expect, it } from "vitest"
import { CLOSEOUT_MARK, KEEPALIVE_TEXT } from "@masp/adapter-core"
import { findOpenCode } from "../helpers/opencode.js"
import { waitFor } from "../helpers/server.js"
import { idleEnv, saveCall, sleep, startIdleRig, type IdleRig } from "../helpers/idle.js"

// LLD 13 §6.3 A3 on the real host: the user always wins. A prompt while MASP's keep-alive or checkpoint is running stops
// that turn and runs on the conversation as it was; a prompt after the compaction has begun waits for it and runs on the
// compacted conversation. Each MASP request is held at the loopback model so the prompt lands while it is running.
const skip = !findOpenCode()
let rig: IdleRig
const SUMMARY = "Compacted by the test."

beforeAll(async () => { if (!skip) rig = await startIdleRig(idleEnv()) }, 120_000)
afterAll(async () => { if (!skip) await rig.stop() })

it.skipIf(skip)("I64: a prompt stops a running keep-alive or checkpoint; one after the compaction began runs on the compacted conversation", async () => {
  const [a, b, c] = [await rig.session("I64 keep-alive"), await rig.session("I64 checkpoint"), await rig.session("I64 compaction")]
  rig.oc.script([c.agentID, CLOSEOUT_MARK], [saveCall({ task: "I64_TASK", state: "I64_STATE", next: "I64_NEXT" }), "saved"])
  await rig.allowTools(c.id)
  const releases = [rig.oc.holdModel(a.agentID, KEEPALIVE_TEXT), rig.oc.holdModel(b.agentID, CLOSEOUT_MARK), rig.oc.holdModel(c.agentID, "<template>")]
  try {
    await Promise.all([a, b, c].map(s => rig.prompt(s.id, `${s.agentID} work`)))

    // A prompt that lands while MASP's own turn is running stops it; the prompt runs uncompacted.
    const during = async (s: typeof a, mark: string, type: "agent.kept_warm" | "agent.closed_out", release: () => void) => {
      await waitFor(async () => rig.requestsOf(s.agentID, mark).length > 0, 40_000, "MASP's held request " + type)
      const text = `${s.agentID} user during ${type}`
      const sent = rig.prompt(s.id, text)
      await waitFor(async () => (await rig.events(s.agentID, type)).some(e => e.outcome === "aborted" && e.reason === "user"), 20_000, type + " aborted by the user")
      release()
      await sent
      await waitFor(async () => rig.requestsOf(s.agentID, text).length > 0, 20_000, "the user's request")
      expect(rig.requestsOf(s.agentID, text).at(-1)).toContain(`${s.agentID} work`)
      expect(rig.requestsOf(s.agentID, text).at(-1)).not.toContain(SUMMARY)
      await sleep(1_000)
      expect((await rig.messages(s.id)).some(m => m.type === "compaction")).toBe(false)
    }

    // A prompt after the compaction began: the compaction completes and the prompt runs on its result.
    const afterCompaction = async () => {
      await waitFor(async () => rig.oc.modelRequests().some(body => body.includes(c.agentID) && body.includes("<template>")), 40_000, "the held compaction request")
      const text = `${c.agentID} user during compaction`
      const sent = rig.prompt(c.id, text)
      await sleep(2_000)
      releases[2]!()
      await sent
      await waitFor(async () => (await rig.events(c.agentID, "agent.closed_out")).some(e => e.outcome === "done"), 20_000, "closed_out done")
      expect((await rig.messages(c.id)).some(m => m.type === "compaction" && m.status === "completed")).toBe(true)
      expect(rig.requestsOf(c.agentID, text).at(-1)).toContain(SUMMARY)
    }

    await Promise.all([during(a, KEEPALIVE_TEXT, "agent.kept_warm", releases[0]!), during(b, CLOSEOUT_MARK, "agent.closed_out", releases[1]!), afterCompaction()])
  } finally { for (const release of releases) release() }
}, 180_000)
