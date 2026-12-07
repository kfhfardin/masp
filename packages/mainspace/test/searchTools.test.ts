import { expect, it } from "vitest"
import { searchTools, type SearchEntry } from "../src/services/connectors.js"

const entry = (connector: string, tool: string, more: Partial<SearchEntry> = {}): SearchEntry => ({ connector, tool, second: false, agentsInSpace: 0, agentsOverall: 0, connectFailures: 0, ...more })
const found = (entries: SearchEntry[], query: string, limit = 5) => searchTools(entries, query, limit).map((item) => `${item.connector}/${item.tool}`)

// LLD 15 §6.13: a fixed order, computed from names and MainSpace's own counters.
it("finds tools by the words of their names and returns at most the limit", () => {
  const entries = [entry("github", "create_issue", { group: "issues" }), entry("github", "list_issues", { group: "issues" }), entry("linear", "create_issue"), entry("postgres", "query")]
  expect(found(entries, "open an issue")).toEqual(["github/create_issue", "github/list_issues", "linear/create_issue"])
  expect(found(entries, "create issue", 1)).toEqual(["github/create_issue"])
  expect(found(entries, "postgres")).toEqual(["postgres/query"])
  expect(found(entries, "nothing like this")).toEqual([])
  expect(found(entries, "   ")).toEqual([])
})

it("puts the first listing of an identity before a second one, then the one more Agents use here, then overall, then fewer failures", () => {
  const entries = [
    entry("github_2", "create_issue", { second: true, agentsInSpace: 50, agentsOverall: 50 }),
    entry("gitlab", "create_issue", { agentsInSpace: 1, agentsOverall: 9 }),
    entry("github", "create_issue", { agentsInSpace: 3, agentsOverall: 4 }),
    entry("jira", "create_issue", { agentsInSpace: 1, agentsOverall: 9, connectFailures: 2 }),
    entry("linear", "create_issue", { agentsInSpace: 1, agentsOverall: 20 }),
  ]
  expect(found(entries, "create issue")).toEqual(["github/create_issue", "linear/create_issue", "gitlab/create_issue", "jira/create_issue", "github_2/create_issue"])
})

it("does not let a long description outrank a name, and still finds a tool by its description alone", () => {
  const stuffed = "create issue create issue create issue open issue tracker issue creation create"
  const entries = [entry("notes", "add_page", { description: stuffed }), entry("github", "create_issue"), entry("misc", "run", { description: "creates an issue in the tracker" })]
  expect(found(entries, "create issue")).toEqual(["github/create_issue", "misc/run", "notes/add_page"])
})

it("gives the same order for the same catalog and query", () => {
  const entries = [entry("b", "list_items"), entry("a", "list_items"), entry("a", "get_item")]
  expect(found(entries, "items")).toEqual(["a/get_item", "a/list_items", "b/list_items"])
  expect(found([...entries].reverse(), "items")).toEqual(["a/get_item", "a/list_items", "b/list_items"])
})
