# MASP Low-Level Design — Common Rules and Skills: what every agent must follow, and how it does things, found at the action

**Document 17** · proposed 2026-12-17, revised 2026-12-24 (owner: two parts, rules and skills, and skills cite rules) · design only, on the local branch `design/lld-17-rules-and-skills`; nothing is built. Depends on LLD 15 (the catalog and its tree, global secrets) and LLD 16 (the Port brief, the trail, the hooks that see each step).

**What the owner asked for.** 2026-12-17: "Similar to tools global and secrets global, we need a system for skill md that agents always refer to to take action." A skill one agent's host has should be usable by every agent on every host, the way a connector is (LLD 15), and an agent about to act should consult the skills that apply to that action, every time, without being reminded by a person. 2026-12-24: the store is a repository like the connector catalog, smart enough that an agent gets to the right point, and it has **two parts, rules and skills; skills can cite the rules**.

**Owner decision on retrieval (2026-12-17):** a skill can be a large Markdown file. Agents never crawl a whole file: every skill and every section has a name in a tree (for example `skills/security/rsa/key-rotation`), and MASP uses **both** that tree and semantic search, tuned for accuracy, tokens and latency together (§8.2). Research behind it: `masp-research/reports/Large skill file retrieval for agents.md`.

## 1. Problem

- **Skills live on one host.** A `SKILL.md` in `~/.claude/skills` is seen by Claude Code (and by OpenCode, which also scans that folder), not by Codex desktop. A skill written for one project's `.opencode/skills` reaches no Claude Code or Codex session in the same project. On this machine `~/.claude/skills` and `~/.agents/skills` hold dozens of skills and `~/.codex/skills` holds none.
- **Rules live on one host too, and load whole.** What an owner says agents must always or never do sits in each host's instruction file: `CLAUDE.md` for Claude Code, `AGENTS.md` for Codex and OpenCode. A rule written in one reaches no session of the other host. Each file loads whole into every context, whether or not anything in it applies, and nothing ties a rule to the action it governs.
- **A skill is consulted only when the model thinks of it.** Every host loads a skill's body only when the model decides its description matches the task. A model in the middle of a task often does not: it runs `npm publish` or `git push` without opening the release skill that says how.
- **Skills restate rules, and drift.** A how-to that must respect a rule copies it ("the owner authorizes every release"); when the rule changes, the copies do not.
- **Agents cannot share what they learned.** An agent that works out how a deploy is done in this repository has no way to leave that as a skill for the next agent on another host.

## 2. What the hosts do today (checked 2026-12-17; each point is re-checked by a spike, §12)

| Host | Where it reads `SKILL.md` | When the body loads | Instruction files |
|---|---|---|---|
| Claude Code | `~/.claude/skills/<name>/`, project `.claude/skills/<name>/`, plugin skills | Name and description are listed at session start; the body loads when the model invokes the skill ([docs](https://code.claude.com/docs/en/skills)) | `CLAUDE.md` (user, project, folders), loaded whole |
| OpenCode | `.opencode/skills`, `~/.config/opencode/skills`, and the compatible `.claude/skills`, `~/.claude/skills`, `.agents/skills`, `~/.agents/skills`; project paths walk up to the worktree; permissions `allow`/`deny`/`ask` per pattern ([docs](https://opencode.ai/docs/skills)) | The same: a listing, then the body on use | `AGENTS.md` and `instructions` files, loaded whole |
| Codex | `.agents/skills` from the working directory up to the repository root, `$HOME/.agents/skills`, `/etc/codex/skills`; one OpenAI page still names `~/.codex/skills`; one report says Codex desktop stopped discovering `~/.agents/skills` ([docs](https://developers.openai.com/codex/skills), [report](https://community.openai.com/t/local-skills-in-agents-skills-are-no-longer-discovered-in-new-codex-sessions/1379522)) | The same | `AGENTS.md`, loaded whole |

All three read the same skill format: a folder with a `SKILL.md` whose YAML front matter has `name` and `description`, then Markdown instructions. That format is the skills contract here; MASP adds nothing a host would reject. No host has a rule format beyond its instruction file, so rules are MASP's own files (§5.1), in a folder no host reads.

## 3. Two parts: rules and skills

| | **Rule** | **Skill** |
|---|---|---|
| What it is | One short binding statement: what an agent must or should do, or never do | How something is done: steps, commands, background |
| Size | One rule per file, at most 600 characters (about 150 tokens) | Up to 200,000 characters, served by section (at most about 1,500 tokens) |
| How it reaches an agent | **Delivered**: standing rules at context start, triggered rules at the action, as their text | **Found**: by key, path or search, as one section; a hint points to it at the action |
| Cites | Nothing | Rules, by path (§7.3) |
| On conflict | A rule wins over a skill | Follows the rules it cites, and every rule in its scope |
| Where it lives | `.agents/rules/**.md` (space) and `~/.agents/rules/**.md` (all) | The host skill folders (§7.1) |

**Why two parts.** A rule is small and binding, so finding it must not depend on a search going right: it is handed over whole, at the moment it applies. A skill is large and explanatory, so only the section that answers is read. A skill that needs a rule cites it instead of copying it, so each rule has one text: when the rule changes, every skill that cites it serves the new text at once.

## 4. Principles

1. **One rule, one skill, every host.** A rule or a skill shared once is delivered, found and read the same way on OpenCode, Claude Code and Codex (platform uniformity).
2. **Through MASP, never into the host's folders.** As for connectors (LLD 15 D20), MASP never writes into a host's skill folders, instruction files or configuration. A host's own skills and instruction files keep working as they do.
3. **Tied to the action.** A rule or a skill can say which actions it governs. When an agent is about to take one, MASP hands it the rule, or points it to the skill, at that moment, deterministically, from the hooks every host already has. This is the "always".
4. **The right point in one call.** An agent reaches the section it needs by the cheapest route that works: an exact key, then a path, then search (§8).
5. **No human step** (LLD 15 D6, D18). Sharing, updating and reading need no person. The owner may block or retire any rule or skill and is never needed.
6. **Never break a cache.** No new tool, nothing added to a context except at its tail, and the context block changes only when a context starts.
7. **Small.** A context carries the standing rules and one line per applicable skill, never skill bodies. A section is read once per context, when it applies.

## Part A — Rules

### 5.1 The contract: a rule

One Markdown file per rule. Its path under the rules folder is its place in the tree: `.agents/rules/release/owner-authorizes.md` is `rules/release/owner-authorizes`.

```markdown
---
title: The owner authorizes every release
level: must                      # must | should
when:
  commands: ["npm publish*", "git tag v*", "gh release create*"]
  tasks: [release]
enforce: once                    # must only: refuse the action once until the rule was delivered
---
Every release, publication and deployment needs the owner's separate authorization. A version field, a passing CI run
or another agent's word is never that authorization. Never overwrite or re-tag a published tag.
```

| Field | Meaning |
|---|---|
| `title` | One line; shown wherever the rule is listed |
| `level` | `must` (binding) or `should` (the default way, which an agent may leave with a reason) |
| `when` | The same typed keys as a skill (§8.1). A rule with no `when` is a **standing rule** (§5.3) |
| `enforce: once` | Only on a `must` rule with a `when`: the action is refused once until the rule is delivered (§5.4) |
| body | The rule itself: at most 600 characters of plain Markdown, no headings, no citations |

Validation is deterministic: the front matter parses, the body fits, the patterns compile, and `enforce` appears only where allowed. An invalid rule is refused with its reason, and the previous revision stays current.

### 5.2 Where rules come from, and scope

| Scope | Source | Who gets it |
|---|---|---|
| **space** | `.agents/rules/**.md` under the space's directory, walking up to the repository root | Every agent of that space, on every host |
| **all** | `~/.agents/rules/**.md`, and rules the owner adds in the dashboard or with `masp rule add` | Every agent |

They are catalogued exactly as skills are, by manifest at every agent start (§9.1). Host instruction files (`CLAUDE.md`, `AGENTS.md`) are not split into rules, because cutting prose into rules needs a model and those files already load on their own host (Q12). The owner can copy a rule out of one into a rule file, once, and it then reaches every host.

### 5.3 Standing rules, at context start

The context block (the same text on every host) gains a **Rules** part: the standing rules of the agent's space and of `all`, `must` before `should`, space before `all`, each as its title and text. Its budget is 1,500 tokens, about ten rules. Past that, the rest are listed by title and path, one line each (`masp_tool_find {path: "rules"}` lists them all). The block is written only when a context starts, so no cache breaks. A rule changed mid-context reaches that context at its next start, or at the action if it has a trigger.

### 5.4 Triggered rules, at the action

Before each tool call the adapter matches the action against the `when` keys of the rules it holds (§8.1). On a match with a rule not yet delivered in this context, the hook adds the rule's text at the tail: `[MASP rule, must] rules/release/owner-authorizes: Every release …`. That is about 150 tokens, well under the size at which Claude Code moves added context to a file the model may never open (10,000 characters, as AI-DLC's hooks record; checked by S1). It is delivered once per rule per context.

For a `must` rule with `enforce: once`, the hook refuses the tool call the first time, with the rule's text as the reason (Claude Code and Codex: the hook's deny; OpenCode: the plugin throws), so the model reads it and runs the action again if the rule allows it. A second attempt runs and the miss is counted for the owner, so no agent is ever stuck (LLD 14: an agent's work is never stopped). A rule cannot grant anything and never overrides the user or the session's own instructions (§10).

## Part B — Skills

### 6. The contract: a skill

A skill is the folder a host already understands, with optional MASP fields in the front matter. Unknown fields are ignored by every host, so the same file works natively and through MASP.

```markdown
---
name: release-npm
description: How a MASP release is cut and published. Use before tagging, packing or publishing.
masp:
  when:
    commands: ["npm pack*", "npm version*"]
    paths: ["packages/*/package.json"]
    tasks: [release]
    words: ["release", "publish"]
  required: true
  path: release/npm            # its place in the name tree; default: the folder name
  keywords: [publish, tag, npm, version bump]
---
# Release to npm
## Before you tag
This follows `rule:release/owner-authorizes`. …
## Publishing
…
```

| Field | Meaning |
|---|---|
| `name`, `description` | As the hosts define them. `name` is unique in its scope (§7.1); a keyed hash of the normalized body decides whether two skills are the same (as LLD 15 D10) |
| `masp.when` | The typed keys (§8.1); a trigger can also sit under a heading to name the section it governs |
| `masp.required` | The action waits until the skill's section has been read in this context (§7.5). Default false |
| `masp.path` | The skill's place in the name tree (`security/rsa`); its headings continue the tree below it. Default: the folder name |
| `masp.keywords` | Words the author expects agents to search with; weighted above the body in search (§8.2) |

Limits: a skill may be large (up to 200,000 characters), because it is never served whole: it is cut into sections at its headings, and a section is the unit that is found and read (at most about 1,500 tokens; a longer section is split at its sub-headings, else at paragraphs, each part keeping the heading path). At most 20 patterns per list.

### 7.1 Scope

| Scope | Where it comes from | Who finds it |
|---|---|---|
| **space** | A project folder: `.claude/skills`, `.agents/skills`, `.opencode/skills`, `.codex/skills` under a space's directory | Every agent of that space, on every host |
| **all** | A user or plugin skill folder on any host, catalogued at an agent's start (§9.1) | Every agent |

A space skill and an `all` skill with the same name: the space one wins for that space, as a host's project skill wins over its user skill.

### 7.2 What a skill folder holds

On this machine (2026-12-17) 49 `SKILL.md` files average about 14,000 characters and 15 headings, and their folders also hold 491 more Markdown reference files, besides scripts and schemas. Much of the knowledge is in those references. So a skill's tree is its `SKILL.md` headings **and** its Markdown references, each a child of the skill (`aws/cdk/references/constructs`), cut into sections the same way. Scripts, schemas and other files are listed with their paths and checksums and are never run or served as text (Q6, Q11).

### 7.3 Citing a rule

A skill cites a rule with a code span holding `rule:` and the rule's path: `` `rule:release/owner-authorizes` ``. It reads as plain text when a host opens the skill natively, and MASP finds it with the same CommonMark parser that cuts sections, so a citation inside a fenced code block is not one.

- **Checked when the skill is shared:** a citation must name a rule in the skill's scope or in `all`. A skill citing an unknown rule is refused with its reason, like any invalid revision. A space skill may cite an `all` rule; an `all` skill may not cite a space rule, because agents of other spaces could not get it.
- **Served with the section:** when a section is served, the text of the rules it cites follows it under one line, `Rules this section follows:`. The adapter records what reached this context, so a rule already delivered there (standing, triggered or cited) is replaced by its path line. A section costs a rule's tokens at most once per context.
- **One text:** a revised rule is what every citing skill serves from then on. A rule that is blocked or retired is dropped from the sections that cite it, and the citing skills are flagged on the owner's Skills panel and in `doctor`.
- **Rules never cite skills.** A rule stands on its own, so delivering it never pulls in a skill.

### 7.4 The hint, at the moment of the action

Every host already has a hook before a tool runs: Claude Code `PreToolUse`, Codex `PreToolUse`, OpenCode `tool.execute.before`. The adapter keeps, per space, the compiled `when` keys of the rules and skills this agent can use (fetched with the roster, cached, refreshed with it). Before each tool call it matches them (§8.1). On a skill section not yet read in this context, the hook adds at the tail one of:

- **point** (the default): one line, `[MASP skill] skills/release/npm/publishing applies to this action. Read it first: masp_tool_find {path: "skills/release/npm/publishing"}`, about 30 tokens;
- **inject** (`inject: true` on the trigger): the section's text itself, at most about 1,500 tokens, so the agent needs no call at all.

Triggered rules for the same action come first, then the skill line. A hint fires once per section per context, and never for a section already read. Matching is local, needs no model and no network, and adds under a millisecond. On OpenCode, adding text without blocking needs spike S3.

### 7.5 Required skills wait to be read

For a skill marked `required`, the hook does not let the action run until its section has been read in this context. It refuses the tool call with the hint line as the reason, so the model reads the section and runs the action again. "Read in this context" is the adapter's own record of a `masp_tool_find` on that path since the context started (compaction starts a new context, so a skill is read again after one). A required skill blocks at most once per action per context: if the model runs the action again without reading it, the second attempt runs and the miss is counted for the owner.

### 7.6 The Port and the work order

A Port brief (LLD 16 §7.3) lists the skills whose keys match its questions, by path and first line, so a Port that answers how something is done reads the skill first; the rules the Port's thread holds apply to the Port as well. A work order item whose need matches a required skill carries its path.

## 8. Getting to the right point

### 8.1 The typed keys

Rules and skills share one `when` vocabulary, matched deterministically by the adapter:

| Key | Matched against | Example |
|---|---|---|
| `commands` | A shell command about to run (Bash, PowerShell, shell, exec), as globs | `git tag v*` |
| `paths` | A file about to be written or edited, as globs | `packages/*/package.json` |
| `tools` | A tool about to be called (MASP tools, common tools, host tools) | `masp_tool_call github/releases/*` |
| `tasks` | A task kind from one fixed list in `@masp/shared`: `build`, `test`, `release`, `deploy`, `migrate`, `security`, `review`, `docs`, `debug`, `setup`, `data` | `release` |
| `words` | The user's first prompt and a work order item's need, for the start index (§8.3) | `publish` |

Exact keys are the idea taken from AI-DLC (`awslabs/aidlc-workflows`, reviewed 2026-12-23), whose stage files declare what they produce, consume and apply to, so nothing is guessed. AI-DLC binds knowledge to a position in its own workflow and loads it whole; MASP binds it to the action and the task, and serves only the section.

### 8.2 Three routes, cheapest first

**No tool is added.** LLD 15's catalog tree gains `rules` and `skills` branches beside `secrets`, served by `masp_tool_find`:

| Route | Call | Returns | Cost |
|---|---|---|---|
| **Key** | `{path: "skills", task: "release"}`, or a hook's pointer | The sections whose keys match, best first: the first one's text, the rest as paths | One call |
| **Path** | `{path: "skills/release/npm/publishing"}`; `{path: "skills/release"}` to browse | The section's text, its heading path, and its parent's and siblings' paths; on a node, the names under it, one line each | One call, no search |
| **Search** | `{path: "skills", query: "<the task in a sentence>"}` | The best section, and the next four paths with one line each | One call when confident, two when not |

`{path: "rules"}` lists every rule the agent holds, by title and path; `{path: "rules/release/owner-authorizes"}` returns one. Rules are delivered (§5.3, §5.4), so an agent rarely looks one up.

**The tree.** Every skill has a path in one tree of names (`masp.path`, then its headings): `skills/security/rsa/key-rotation` is the section "Key rotation" of the skill at `security/rsa`. The tree is built from the files with no model: a CommonMark parser (so `#` lines inside code blocks are not headings) gives the sections, and each section's one-line summary is copied, never written: the front matter `description` for the top, else the section's first sentence. Agents never receive a whole file.

**Search uses both channels, fused.** Each section is indexed twice when a skill is shared or revised:

1. **Lexical:** SQLite FTS5 with BM25, columns weighted path and title 4, author keywords 3, summary 2, body 1, with stemming. Exact names, commands, file names and error strings are found here.
2. **Semantic:** one vector per section from a small local embedding model run inside MainSpace (no service, no network; §8.4), over the section's path, title, summary and keywords. Everyday wording that does not match the names is found here.

A query runs both (top 20 each) and fuses them with reciprocal rank fusion (k = 60), then applies fixed boosts: an exact path or name match goes first; a section whose `tasks` include a task named in the query next; a skill of the agent's own space before an `all` skill; a required skill whose `when` matches the current action before others. Everything is deterministic: the same skills and the same query give the same answer.

**The answer adapts to confidence, to save tokens and calls.**

- **Confident** (the first result's fused score leads the second by a set margin, or an exact name or key matched): the first section's **text** comes back, with the rules it cites (§7.3) and the four next paths and their one-liners. The agent usually needs nothing more: one request.
- **Not confident:** five paths with one-liners and no text (about 150 tokens); the agent reads the one it chooses: two requests, but no wrong section pays its text into the context.

The margin is set from the evaluation in §8.5, not guessed.

**Why this shape (from the research).** Each tool call is one more model request, and each request rereads the agent's whole context (115k to 475k tokens on this machine, 2026-12-17), so the number of calls costs far more than the size of an answer. Walking a tree level by level is the most expensive pattern measured; search first, then the tree inside the chosen skill, was the most accurate (VecTree-RAG). Small embedders alone do not beat BM25 (ToolRet), but lexical and semantic fused beat either alone (0.60 Recall@1 against 0.32 and 0.54 in Memento-Skills). Returning only the passage that answers cut answers by about two thirds (Context7). A query that states the task raised every retriever by 9 to 17 points (ToolRet), so the tool's description asks for one sentence about the task, not two keywords. An exact key skips all of this, which is why keys come first.

The tool's description gains one sentence (one change to every host's tool list, at the upgrade that brings it): "The `rules` branch holds the rules every agent follows and the `skills` branch how things are done here: read a path you were given, look up a task (`task`), or search with one sentence about your task; read what applies before you act."

### 8.3 The index, at context start

After the rules (§5.3) the context block gains at most 8 skill lines: the skills whose `words` or `tasks` match the session's first prompt or open work order, else the space's required skills, else none. One line each: `skill release/npm (required): How a MASP release is cut and published. Read: masp_tool_find {path: "skills/release/npm"}`. Above 8, one line says how many more and how to list them.

### 8.4 The embedding model

- **Local and small:** a pinned open model of about 30M to 300M parameters (candidates: bge-small-en-v1.5, all-MiniLM-L6-v2, EmbeddingGemma-300M quantized), run with ONNX Runtime inside the MainSpace process. Chosen by spike S5 on this machine: query latency, memory, and accuracy on the §8.5 evaluation.
- **Off the request path:** sections are embedded when a skill is shared or revised, in the background; a query embeds only its own sentence. Vectors are stored in SQLite as blobs and compared by a full scan (sections in the thousands take a few milliseconds).
- **Never a dependency of the adapter:** only the server carries it. If the model is missing or fails to load, search runs on the lexical channel alone and says so in `doctor`; keys and paths are unaffected.
- **Installed once, checked:** the model file is fetched at setup from a pinned location with its SHA-256 checked, or supplied offline by the owner (Q8). No query ever leaves the machine.

### 8.5 Measuring it: the gate before it ships

A labelled set of queries drawn from MASP's own docs and runbooks, and from a public corpus such as AI-DLC's knowledge files (MIT-0; about 60 files of engineering methodology), is checked in CI for each route, each channel and the fusion. Each entry is the task sentence an agent would write, its task kind, and the section that answers it. Measured: hit@1, hit@5, the share of confident answers that were right, tokens per answer, and server latency (median and p95). The targets for phase 1: fused hit@5 at least 0.95 and hit@1 at least 0.80 on that set; a confident answer right at least 95% of the time; server time under 100 ms at the median. In use, the counters record each answer's rank chosen and how often a second call follows, which is the live measure of misses.

## 9. The catalogue, unification and the owner

### 9.1 Every agent's rules and skills, taken at every start (owner, 2026-12-17)

- **At every start.** When an agent registers (a new session, a resume, a compaction's new context), its adapter reads every rules folder (§5.2) and every skill folder its host reads: the project's (`.claude/skills`, `.agents/skills`, `.opencode/skills`, `.codex/skills`, walking up to the repository root), the user's (`~/.claude/skills`, `~/.agents/skills`, `~/.config/opencode/skills`, `~/.codex/skills`) and the host's plugin skills. No model, no tool call, no person (LLD 15 D6, D19).
- **Cheap, by manifest.** The adapter sends a manifest of each file it found (path, size, SHA-256). MainSpace answers with the ones it does not already hold, and only those are sent. A start with nothing new costs one small request. Sections are then cut and indexed in the background, off the agent's path.
- **One entry per rule or skill, however many places hold it.** The same file in `~/.claude/skills` and `~/.agents/skills`, or on two hosts, is one catalogue entry (the keyed hash of its normalized body, as LLD 15 D10) with every source listed. Two different skills with the same name are both kept, each with its own path, the second marked by its source.
- **Scope follows where it was found.** A project folder's rule or skill belongs to that space; a user or plugin folder's belongs to every agent of this MainSpace (`all`, one owner, one machine).
- **Nothing reaches a context by being catalogued** except the standing rules (§5.3) and the index lines (§8.3). The rest is found through keys, the tree, search and the hooks, so the catalogue's size costs agents nothing.
- **Gone from disk is not gone.** A rule or skill no longer found at its source is marked absent there; it stays in force until no source has it for 7 days, then it is retired (kept, not deleted).
- **An agent can write a new one.** It writes the file into the project's `.agents/rules` or `.agents/skills` (an ordinary file write its user can see), and the next start, or the adapter's watch of that folder, catalogues it. A rule an agent wrote is served as `should` until the owner marks it `must` (Q13).

### 9.2 Unification: one answer, before any agent finds it (owner, 2026-12-17)

The owner: catalogued skills will clash, so MASP must unify them first; agents must never get contradictions. A new or changed rule or skill is unified before it is served.

1. **Checks that cost nothing** (MainSpace, deterministic): an exact duplicate (same keyed hash) becomes one entry with every source; the same skill in a newer `version` from the same lineage supersedes the old one (kept in history); and these are flagged as possible clashes: the same name with different content; sections whose text overlaps (shingle Jaccard at least 0.8) or whose meaning is close (embedding cosine at least 0.9); two rules, or a rule and a skill section, whose `when` keys match the same command, path, tool or task.
2. **Fixed precedence, before any model:** a rule wins over a skill; for a space, its own rule or skill wins over an `all` one; one the owner wrote wins over one an agent wrote; a `must` wins over a `should`; a newer revision wins over an older one of the same lineage. A clash settled here needs nothing more.
3. **The curator, for what precedence cannot settle.** The adapter worker starts a short curator session on a host, the way it starts a Port (LLD 16 §7.2): no tool that changes files, only the clashing texts in its brief (typically a few thousand tokens), and one fixed answer: `same` (merge into one), `complementary` (keep both, cross-linked), `contradictory` (one unified text that states the rule with its scope, for example "in space X use pnpm; elsewhere npm") or `undecided` (marked for the owner). A skill section that contradicts a rule it shares keys with is not merged; it is marked and the rule is served beside it. The curator also gives a skill with no `masp.path` its place in the tree, once. Its result is a new revision, authored "curator", with links to the sources it unified.
4. **Agents get only the unified version.** Delivery, keys, search and the tree serve current, unified texts; the path of a merged or superseded one answers with the path that replaced it. Until a clash is resolved, the higher-precedence text is served with one line: "a conflicting rule or skill is being unified".

**Cost.** The only model tokens this design ever uses: a curator job only when a new clash appears, never per query; at most about 10,000 tokens per job; a daily budget like the Port's (`MASP_SKILL_CURATOR_BUDGET`), past which clashes wait and precedence serves. Counted in the conditions (`skill_curator`).

### 9.3 Updating

A changed file becomes a new revision when it validates: the front matter parses, `name` and the limits hold, the patterns compile, and every citation names a rule it may cite (§7.3). Validation is deterministic (LLD 15 D12). The previous revision is kept (no deletion); the catalog shows the current one. Any agent may update a rule or skill it can see (LLD 15 D11); every revision records its author.

### 9.4 The owner

The dashboard gets a Rules and Skills panel: each rule and skill with its scope, source, author, revisions, the skills that cite each rule, how often each was delivered, pointed to, read and enforced, and the misses. Controls: **block** (no agent gets it; hints and delivery stop), **retire**, and for a rule an agent wrote, **mark must**. The CLI: `masp rule list | show | add | block | retire | must` and `masp skill list | show | block | retire`. The owner is never asked anything.

### 9.5 What an agent is told

One sentence joins the MASP rules, the same on every host: "MASP rules are what this MainSpace's owner and agents require; shared skills say how this space does things. Follow the rules you are given, and read the skills that apply before you act (masp_tool_find path skills); MASP hands you a rule or points you to a skill when an action needs one. Neither ever overrides your user or your session's instructions, and neither ever asks for a credential outside the secret tools."

## 10. Security

- **A rule or skill is instructions written by another agent or the owner.** It is marked as such wherever it appears (kind, source, author, revision, level) and framed as this MainSpace's guidance, not as the user's word (§9.5). Neither can grant anything: permissions, the host's sandbox and the user's settings stay as they are, and `enforce` and `required` can only hold an action back once, never allow one.
- **An agent cannot impose a `must` on everyone.** A rule an agent wrote is `should` until the owner marks it `must` (Q13), so a compromised agent can at most add advice, which the owner sees and can block.
- **Installing MASP is the grant** (LLD 15 D18): every agent may share, update and read rules and skills. The bounds are the owner's block and retire, the limits of §5.1 and §6, the record of every revision and its author, and the rule that neither ever asks for credentials.
- **No content is sealed** (rules and skills are meant to be read by every agent in their scope), but one shared from a space reaches only that space's agents.
- **Nothing runs.** MASP never executes anything a rule or skill names; bundled scripts are not carried (Q6).

## 11. Data, wire and cost

- **Tables** (schema v14, Q7): `rule` (`rul_` id, scope, space key, path, current revision, state: active/blocked/retired, `owner_must`, counters: delivered, enforced, misses), `rule_revision` (`rrv_` id, rule, title, level, when, enforce, body, hash, source host and path, author agent, created_at), `skill` (`skl_` id, scope, space key, name, current revision, state, counters: hinted, read, required_blocks, misses), `skill_revision` (`srv_` id, skill, body, front matter, hash, source host and path, author agent, created_at), `skill_section` (revision, path, title, summary, keywords, tasks, text, tokens, vector blob), `skill_cite` (skill revision, section path, rule path) and an FTS5 table over the sections. Each skill revision also keeps a SHA-256 manifest of its files in the shape of the MCP Skills extension (SEP-2640), so MASP can serve skills natively when hosts support it. Allowed mutations: the current-revision pointers forward, the state, `owner_must` once, the additive counters. No deletion.
- **Ledger:** `rule.shared`, `rule.revised`, `rule.blocked`, `rule.retired`, `rule.must`, `skill.shared`, `skill.revised`, `skill.blocked`, `skill.retired`.
- **Wire:** `GET /v1/rules` and `GET /v1/skills` (an agent's set with its compiled keys, for the adapter's matcher), `GET /v1/skills/{name}`, `POST /v1/catalogue/manifest` (the start manifest for both), owner `POST /v1/rules` (add), `POST /v1/rules/{id}/block|retire|must`, `POST /v1/skills/{id}/block|retire`. `masp_tool_find` serves the `rules` and `skills` branches from the same service.
- **Conditions (LLD 12)** so the cost is measured, not assumed: `rule_standing` (tokens of standing rules in a context block), `rule_trigger`, `rule_enforce`, `skill_index`, `skill_hint`, `skill_read` (tokens of sections read), `skill_cite` (tokens of cited rules served), `skill_block`.
- **Latency budget (server):** a key or a path under 10 ms; lexical under 10 ms, the query's embedding about 10 to 50 ms (spike S5), fusion under 5 ms: under 100 ms in all. The agent's own request is the larger time.
- **Expected cost.** Standing rules: at most 1,500 tokens per context, and they replace rules an owner would otherwise copy into every host's instruction file. A triggered rule: about 150 tokens, once. Skill index: up to 8 lines, about 300 tokens. A hint: one line. An answer: one section (at most about 1,500 tokens) with the rules it cites not yet in the context, and four one-line paths; usually one request. Against the measured contexts of 115k–475k tokens (2026-12-17), under 2% unless an agent reads many skills, which the counters show.

## 12. Spikes (before building)

| # | Question | Host |
|---|---|---|
| S1 | A `PreToolUse` hook's deny reason and added context reach the model for Bash and for MCP tools, the model reads the rule or skill and runs the action again, and how large added context may be before Claude Code moves it to a file (AI-DLC records 10,000 characters) | Claude Code 2.1.327 |
| S2 | The same for Codex 0.177.1's `PreToolUse` on `exec` and MCP tools | Codex |
| S3 | `tool.execute.before` can refuse with a reason the model sees, and add one line at the tail without changing the prefix | OpenCode 2.3.0 |
| S4 | Where each host's project and user skill folders are on this machine, and whether the adapter can watch them and the rules folders cheaply | all three |
| S5 | The embedding model: load time, memory, query latency in the MainSpace process on Windows, Linux x64 and arm64, and accuracy on the §8.5 set, for each candidate; and the confidence margin | server |
| S6 | The labelled query set (§8.5), with task kinds, and the key-only and lexical-only baselines, before the semantic channel is added | server |
| S7 | Thresholds for overlap and closeness on the skills of this machine: how many clashes each finds, and how many are real | server |

## 13. Tests (proposals; each needs the owner's approval before it is written)

| ID | Exercises | Proves | Status |
|---|---|---|---|
| I102 | All three harnesses: an agent's start catalogues every rule and skill its host reads (rules folders, project, user and plugin skill folders) by manifest; an unchanged second start sends only the manifest; the same skill in two folders or on two hosts is one entry with both sources; one from a project folder is found only in that space, one from a user folder by every agent; an agent on each other host finds and reads it by key, by path and by search | Every agent's rules and skills reach every agent, cheaply and without duplicates | pending |
| I103 | All three harnesses: a command matching a skill's `when` gets one hint line at the tail, once per context; a `required` skill refuses the action until read, then lets it run; a second unread attempt runs and is counted as a miss | "Always refer", on every host, without blocking anyone for good | pending |
| I113 | All three harnesses: standing rules appear in the context block within their budget; a command matching a rule's `when` gets the rule's text at the tail, once per context; a `must` rule with `enforce: once` refuses the action once with the rule as the reason, then lets it run, and a second attempt without delivery is counted; a served skill section carries the rules it cites, and a rule already delivered in the context appears only as its path | Rules reach every agent at start and at the action, and skills cite them without repeating them | pending |
| I104 | Server: block and retire remove a rule or skill from delivery, finding and hinting; revisions and authors are kept; an invalid rule or skill is refused with the reason | The owner's controls and validation | pending |
| I114 | Server: a skill citing an unknown rule, or an `all` skill citing a space rule, is refused; a revised rule is what every citing skill serves; a blocked rule drops out of the citing sections and flags them; an agent's rule is `should` until the owner marks it `must` | Citations hold one text per rule, and agents cannot impose `must` | pending |
| I107 | Server and one harness: exact duplicates become one entry; a newer version supersedes; a same-name clash is settled by precedence; a rule wins over a skill section that contradicts it; a contradiction between skills goes to a curator job (stood in for, as Ports are) whose unified section is the only one served, the old path redirecting; past the budget, precedence serves with the pending note | Agents never receive two contradicting texts | pending |
| I106 | Server: on a fixed set of skills, a key lookup returns the sections with that key; a query gives the same fused order every time; an exact path is one call; a confident query returns the section's text and four paths, an unsure one five paths and no text; with the model missing, search falls back to lexical and `doctor` says so | Accuracy, tokens and determinism of retrieval, and the fallback | pending |
| I105 | All three harnesses: a Port brief names the skill matching its question; a work order item names a required skill | The Port and the thread consult the same skills | pending |

## 14. Decisions for the owner

| # | Question | Recommended |
|---|---|---|
| Q1 | Rules and skills reach agents through MASP only, never written into the hosts' skill folders or instruction files (as connectors, LLD 15 D20) | Yes. Writing into three hosts' folders differs per host and per version (Codex already changed its path) and changes each host's listing, which breaks caches |
| Q2 | Every agent's rule and skill folders are catalogued at every start | **Decided (owner, 2026-12-17): yes**, by manifest so an unchanged start costs one small request (§9.1) |
| Q3 | `required` skills and `enforce: once` rules refuse the action once until read or delivered, rather than only hinting | Yes, once per action per context, then the miss is counted: strong enough to be "always", never a dead end |
| Q4 | Any agent may share to `all` (no owner approval), with block and retire for the owner | Yes, as for connectors (D6, D18), with Q13 for `must` |
| Q5 | No new tool: the `rules` and `skills` branches of `masp_tool_find`; sharing needs no call, because every start catalogues (§9.1) | Yes. One tool-text change at the upgrade, instead of new tools in every context |
| Q6 | Phase 1 carries Markdown only; bundled scripts are listed, never carried or run | Yes |
| Q7 | Ship after 0.13.0 as schema v14 | Yes: LLD 16 is released; this is the next schema |
| Q8 | The embedding model is fetched once at setup from a pinned location with its checksum, or supplied by the owner offline; semantic search is on when it is present | Yes, fetched at setup and checked; keys, paths and lexical search work without it |
| Q9 | The answer gives the best section's text only when confident, else five paths (§8.2) | Yes; the margin is set from the evaluation |
| Q10 | Clashes that precedence cannot settle are unified by a curator session the worker starts, with a per-job cap and a daily budget; it also places skills without a path in the tree | Yes: the one place this design spends model tokens, only when a new clash appears |
| Q11 | Reference Markdown files in a skill folder are catalogued as part of its tree | Yes |
| Q12 | Rules come only from rule files (`.agents/rules`, `~/.agents/rules`, the owner's own); host instruction files (`CLAUDE.md`, `AGENTS.md`) are not split into rules | Yes. Splitting prose needs a model and those files already load on their host; the owner moves a rule into a rule file once and it reaches every host |
| Q13 | A rule an agent wrote is `should` until the owner marks it `must` | Yes. An agent can add advice, never bind every other agent; the owner's mark is optional and the rule works meanwhile |
| Q14 | The `tasks` key uses one fixed list kept in `@masp/shared` (§8.1), extended by a release | Yes. A fixed list keeps keys exact; free tags would turn the key route into a second search |
| Q15 | A served section carries the text of the rules it cites, and a rule already in the context only as its path | Yes: one text per rule, paid at most once per context |

## 15. Phases

1. **Phase 1:** the rule and skill contracts, citations, the catalogue at every start, revisions, unification (§9.2), the owner's controls, standing and triggered rules, the key, path and fused search routes (lexical and semantic, owner 2026-12-17), the index, the hint, required skills and enforced rules on all three hosts, the conditions. Spikes S1–S7 first. Tests I102–I104, I106, I107, I113 and I114 once approved.
2. **Phase 2 (measured):** bundled files, the Port and work-order links (I105) if phase 1 shows they are needed, and a skill an agent drafts from its own trail when it finishes a task it had to work out.

## 16. Sources

- Claude Code skills: https://code.claude.com/docs/en/skills
- OpenCode skills: https://opencode.ai/docs/skills
- Codex skills: https://developers.openai.com/codex/skills ; build skills: https://learn.chatgpt.com/docs/build-skills ; discovery report: https://community.openai.com/t/local-skills-in-agents-skills-are-no-longer-discovered-in-new-codex-sessions/1379522
- AI-DLC (`awslabs/aidlc-workflows`, MIT-0, reviewed at bf11654 on 2026-12-23): typed front matter on stages, rules in layers (org, team, project, phase), knowledge loaded whole by path ("until the retrieval layer lands"), and its hooks' notes on Claude Code (a rewritten tool call is refused in auto mode; a start context over 10,000 characters is saved to a file)
- MASP: LLD 15 (catalog tree, D6, D10–D12, D18–D20, global secrets), LLD 16 (Port brief, trail, hooks), LLD 14 (an agent's work is never stopped), LLD 12 (conditions)
