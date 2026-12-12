import { expect, it } from "vitest"
import { buildToolTree } from "../src/services/connectors.js"

const tools = (...names: string[]) => names.map((name) => ({ name }))

// LLD 15 §6.9 and §6.13: groups and the category come from tool names by fixed tables.
it("leaves a small connector ungrouped and still gives it a category", () => {
  expect(buildToolTree(tools("query", "list_tables", "describe_table"))).toEqual({ category: "data", groups: null })
  expect(buildToolTree(tools("do_thing"))).toEqual({ category: "other", groups: null })
})

it("groups a large connector by the noun in each name, whatever the word order or case style", () => {
  const tree = buildToolTree(
    tools(
      "create_issue", "list_issues", "get_issue", "issues_search", "updateIssue",
      "create_pull_request", "list_pull_requests", "merge-pull-request",
      "get_commit", "list_commits",
      "fork_repository", "search", "get_me", "list_branches",
    ),
  )
  expect(tree.category).toBe("code")
  expect(tree.groups).toEqual({
    commits: ["get_commit", "list_commits"],
    issues: ["create_issue", "get_issue", "issues_search", "list_issues", "updateIssue"],
    requests: ["create_pull_request", "list_pull_requests", "merge-pull-request"],
    other: ["fork_repository", "get_me", "list_branches", "search"],
  })
})

it("gives the same tree for the same tools in any order", () => {
  const names = ["send_message", "list_channels", "get_channel", "reply_thread", "list_threads", "read_message", "get_user", "list_users", "search_messages", "open_channel", "close_channel", "list_messages", "delete_message"]
  const a = buildToolTree(tools(...names))
  const b = buildToolTree(tools(...[...names].reverse()))
  expect(b).toEqual(a)
  expect(a.category).toBe("messages")
  expect(Object.keys(a.groups!)).toEqual(["channels", "messages", "threads", "users"])
})
