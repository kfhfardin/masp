import { expect, it } from "vitest"
import { openFolders } from "../src/library/watch.js"

// LLD 17 §4.4: the folder watch acts for one Agent in each directory that has an open session.
const agent = (agent_id: string, directory: string, kind = "thread", last_seen = 1) => ({ agent_id, directory, kind, last_seen })

it("names each directory once, for a thread before a subagent and the one seen last", () => {
  expect(openFolders([])).toEqual([])
  expect(openFolders([
    agent("agt_child", "C:\\src\\app", "subagent", 9),
    agent("agt_old", "C:/src/app", "thread", 3),
    agent("agt_new", "C:/src/app/", "thread", 5),
    agent("agt_only_child", "/home/u/lib", "subagent", 2),
    agent("agt_later_child", "/home/u/lib", "subagent", 4),
    agent("agt_nowhere", ""),
  ])).toEqual([{ agent: "agt_later_child", dir: "/home/u/lib" }, { agent: "agt_new", dir: "C:/src/app" }])
})
