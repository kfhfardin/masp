# MASP Low-Level Design — Common Rules and Skills: one registry every agent follows and consults before it acts

**Document 17** · proposed 2026-12-17 · approved for building by the owner on 2026-12-24 (§16) · phase 1 built; it ships in 0.13.1 as schema v14, and phase 1.1 (§7.8) as schema v15. Phases 2 and 3 are not built (§17). Depends on LLD 15 (the catalog and its tree, global secrets) and LLD 16 (the Port, the work order, the hooks that see each step).

## 1. What this is

MASP already gives every agent on every host the same tools (LLD 15: one connector catalog) and the same secrets (global secrets). This document adds the third shared thing: **what agents must follow and how things are done here**. It is a registry, like the connector catalog, with two parts:

- **Rules** are the strict guidance: short binding statements that set the core boundaries of the work ("the owner authorizes every release"). The owner sets them. An agent changes a rule only with its user's permission. Most are for one specific case, and together they are more than any one agent could hold, so no agent is given all of them. A rule is *delivered* to an agent when its case comes up: at the action it governs, or when the agent names the task. Only the few that apply to everything are in a context from its start.
- **Skills** are the actual guide: how the work is done inside those boundaries, and the principles behind it (`SKILL.md` folders, the format all three hosts already read). A skill is a living document: agents update it automatically as they learn, under the update rules the skill cites (§7.7). They can be large, so they are never served whole. An agent *finds* the one section it needs, in one call.

Rules and skills cite each other instead of copying, so each text exists once. MASP makes sure every cited file exists in the registry, where every agent on every host can read it.

Before every action an agent takes, the registry is checked for a rule or a skill that applies. That check is what this design is built around and optimized for (§4.4). It runs on every action on every host, the agent cannot forget it, it costs no model request, and it adds nothing to a context when nothing applies.

The registry has to be smart enough that an agent gets to the right point without reading around. It does that with exact keys first (the command, file, tool or task at hand), a tree of ideas, skills and sections second, and search last. It adds no tool, breaks no prompt cache and calls no language model; search uses a small embedding model that runs inside MainSpace (§8.5). It needs a person for two things only. A boundary changes only on the owner's word: a rule, or a change to a skill that would loosen one (§6.2, §7.7). And when two rules, or two skills, of equal standing conflict, the agent that meets the conflict asks its user, and the answer holds for every agent (§9.2).

## 2. The problem

- **Skills live on one host.** A `SKILL.md` in `~/.claude/skills` is seen by Claude Code (and by OpenCode, which also scans that folder), not by Codex desktop. A skill in one project's `.opencode/skills` reaches no Claude Code or Codex session in the same project. On this machine `~/.claude/skills` and `~/.agents/skills` hold dozens of skills and `~/.codex/skills` holds none.
- **Rules live on one host too, and load whole.** What an owner says agents must always or never do sits in each host's instruction file: `CLAUDE.md` for Claude Code, `AGENTS.md` for Codex and OpenCode. A rule written in one reaches no session of another host. Each file loads whole into every context, whether or not anything in it applies. Most of what an owner requires is for one specific case (a release, a migration, one folder, one tool), so a registry that gave every rule to every agent would repeat that fault at a larger size.
- **Nothing is tied to the action.** A host loads a skill's body only when the model decides its description matches the task. A model in the middle of a task often does not: it runs `npm publish` or `git push` without opening the release skill that says how, or remembering the rule that forbids it.
- **Large files are read whole or not at all.** On this machine 49 `SKILL.md` files average about 14,000 characters, and their folders hold 491 more Markdown reference files. An agent that needs one paragraph pays for the file.
- **A flat list does not scale.** Each host lists every skill's name and description at session start. That works for dozens. A registry that gathers every agent's skills can hold thousands, and no agent can read 5,000 descriptions to pick one.
- **Skills restate rules, and drift.** A how-to that must respect a rule copies it. When the rule changes, the copies do not.
- **Agents cannot share what they learned.** An agent that works out how a deploy is done in this repository has no way to leave that for the next agent on another host.

## 3. What the hosts do today

| Host | Where it reads `SKILL.md` | When the body loads | Instruction files |
|---|---|---|---|
| Claude Code | `~/.claude/skills/<name>/`, project `.claude/skills/<name>/`, plugin skills | Name and description are listed at session start; the body loads when the model invokes the skill ([docs](https://code.claude.com/docs/en/skills)) | `CLAUDE.md` (user, project, folders), loaded whole |
| OpenCode | `.opencode/skills`, `~/.config/opencode/skills`, and the compatible `.claude/skills`, `~/.claude/skills`, `.agents/skills`, `~/.agents/skills`; project paths walk up to the worktree ([docs](https://opencode.ai/docs/skills)) | The same: a listing, then the body on use | `AGENTS.md` and `instructions` files, loaded whole |
| Codex | `.agents/skills` from the working directory up to the repository root, `$HOME/.agents/skills`, `/etc/codex/skills`; one OpenAI page still names `~/.codex/skills`, and one report says Codex desktop stopped discovering `~/.agents/skills` ([docs](https://developers.openai.com/codex/skills), [report](https://community.openai.com/t/local-skills-in-agents-skills-are-no-longer-discovered-in-new-codex-sessions/1379522)) | The same | `AGENTS.md`, loaded whole |

All three read the same skill format: a folder with a `SKILL.md` whose YAML front matter has `name` and `description`, then Markdown. That format is the skill contract here, and MASP adds nothing a host would reject. No host has a rule format beyond its instruction file, so rules are MASP's own files (§6.1). Each point in this table is checked again by a spike (§14).

## 4. The model

### 4.1 Two kinds of entry

| | **Rule** | **Skill** |
|---|---|---|
| What it is | Strict guidance: one short binding statement that sets a boundary, something an agent must do or must never do | The actual guide: how the work is done inside the boundaries, and the principles behind it (steps, commands, reasons) |
| Who changes it | The owner, or an agent with its user's permission and never without it (§6.2) | Every agent, automatically and with no approval, following the update rules the skill cites and passing the regression check (§7.7) |
| Size | One rule per file, at most 600 characters (about 150 tokens) | Up to 200,000 characters, served one section at a time (at most about 1,500 tokens) |
| How it reaches an agent | **Delivered** as its text when its case comes up: at the action, or when the agent names the task. The few that apply to everything are in the context from its start | **Found** as one section, by key, path or search; a pointer leads to it at the action |
| How many an agent gets | Only those whose case it meets, never the set | Only the sections it reads |
| Cites | Rules and skills, by their MASP paths (§7.4) | Rules and skills, by their MASP paths |
| On conflict | A rule wins over a skill. Two rules of equal standing: the agent asks its user (§9.2) | Follows the rules it cites and every rule in its scope. Two skills of equal standing: the agent asks its user |
| Where it lives | `.agents/rules/**.md` (a space) and `~/.agents/rules/**.md` (all) | The skill folders each host reads (§7.2) |

**Why two kinds.** They are different things, not two sizes of one thing.

- **Rules are strict guidance.** They set the core boundaries of the work: what must always be done and what must never be done. They bind every agent, and no agent moves them on its own. An agent changes a rule only with its user's permission.
- **Skills are the actual guide.** They say how the work is done inside those boundaries, and the principles behind it. A skill is a living document, so agents update it automatically. An agent that finds a skill wrong, out of date or incomplete revises it, and the next agent on any host gets the better text. The update itself is governed by rules: each skill cites the rules an agent must follow to change it, including the regression check it must perform (§7.7).

So the boundaries stay fixed while the know-how inside them keeps improving. A skill can never move a boundary: a rule wins over a skill, whatever an agent has written into the skill (§9.2).

How each is served follows from what it is. A rule is short and binding, so it is handed over whole when its case comes up, and getting it never depends on a search going right. A skill is long and explanatory, so only the section that answers is read. Each cites the other instead of copying (§7.4), so every text exists once.

**No agent holds them all.** Rules are for cases, so a registry can hold hundreds or thousands of them, and its size must cost an agent nothing. Every rule names its case with the keys below. An agent meets a rule only by meeting its case. The rule set is never loaded into a context, never listed in full, and never held as text by an adapter.

### 4.2 One set of keys

A rule or a skill says what it applies to with typed keys under `when`. The adapter matches them with no model and no network:

| Key | Matched against | Example |
|---|---|---|
| `commands` | A shell command about to run (Bash, PowerShell, shell, exec), as globs | `git tag v*` |
| `paths` | A file about to be written or edited, as globs | `packages/*/package.json` |
| `tools` | A tool about to be called (MASP tools, common tools, host tools) | `masp_tool_call github/releases/*` |
| `tasks` | The task an agent names when it looks something up, from one list in `@masp/shared` that grows with releases and that an owner can add to (`masp task add`): `build`, `test`, `release`, `deploy`, `migrate`, `security`, `review`, `docs`, `debug`, `setup`, `data` | `release` |
| `words` | A prompt, or an open work order's need: when a context starts and each time a task arrives (§4.4, §6.3, §8.4) | `publish` |
| `updates` | A skill about to be changed: a write to any file of it, in any host's folder, matched by the skill's MASP path. Only on a rule (§7.7) | `skills/release/**` |

A file that names a task not on the list is not refused: the entry is kept, the unknown task is reported, and it starts to match once the task is listed. At most 20 patterns per list. An entry applies when any one of its patterns matches. A pattern that would match everything (`*`) is refused: a rule for everything says `always` (§6.3). `updates: ["skills/**"]` is allowed, because it means every skill update and not every action. Exact keys are the idea taken from AI-DLC (`awslabs/aidlc-workflows`), whose stage files declare what they produce, consume and apply to, so nothing is guessed. AI-DLC binds its knowledge to a position in its own workflow and loads it whole. MASP binds to the action and the task, and serves only the part that applies.

### 4.3 One example, end to end

A space has 300 rules. One is `rules/release/owner-authorizes` (triggered by `git tag v*`, enforced once). The space also has a skill, `skills/release/npm`, whose section "Before you tag" cites that rule and is triggered by the same command. A Codex thread in that space is asked to cut a release.

1. **Its context starts.** The context block carries the three rules of the space that apply to everything, and one line for the release skill because the prompt says "release". None of the other rules is in the context.
2. **It runs `git tag v0.14.0`.** The hook before the tool matches the command. The rule has not been delivered in this context and is enforced, so the call is refused once. The reason the model sees is the rule's text (about 150 tokens) and one line pointing to `skills/release/npm/before-you-tag` (about 30 tokens).
3. **It reads the section.** One call, `masp_tool_find {path: "skills/release/npm/before-you-tag"}`, returns that section only. The rule it cites is already in the context, so it comes back as a path, not as text again.
4. **It asks its user, as the rule says,** and runs the tag once the owner has authorized the release. Nothing is refused twice.

The same happens on Claude Code and OpenCode, with the same words. The cost was one extra call and under 2,000 tokens, and nobody had to remind the agent. The 296 rules for other cases cost it nothing.

### 4.4 The check before every action

Before every action, the registry is checked for any rule or skill that applies to it. Everything else in this document (the keys, the tree, the catalogue) exists to make that check complete, right, fast, and free when nothing applies.

**Who runs it.** The agent's adapter, in the host's hook before a tool runs (§10). The model does not have to remember to look, so the check cannot be skipped or forgotten. It also costs no model request. A model that looked for itself before each action would reread its whole context each time (115,000 to 475,000 tokens on this machine), which is the most expensive way to do it.

**When.**

| Moment | Checked against | What the agent gets |
|---|---|---|
| A context starts | `always` rules, and `words` against the prompt and open work orders | The Rules part and the skill index (§6.3, §8.4) |
| A prompt or a work order arrives | `words`, the ones an author declared | Rules as text and skill lines at the tail, for entries not yet delivered in this context. A prompt that says none of those words gets nothing |
| **Before every tool call** (a command, a file write or edit, any tool, a subagent started) | `commands`, `paths`, `tools`, and `updates` for a write to a skill | The rule's text, a pointer to the section, or one hold-back (§6.4, §6.5, §7.5 to §7.7) |
| A turn is about to end | The `verify` of the rules delivered in that turn | One line per open verification, once (§6.5) |
| The agent decides to look | `tasks`, a path or a sentence | What it asks for (§8.1) |

The last row is the agent's own choice. Apart from what is handed to it, an agent looks up rules and skills whenever it finds it necessary, as often as it wants.

A subagent's actions are checked like its parent's.

**Against what.** Every rule and every skill section in the agent's scope, as the folders are now:

- **Fresh.** The adapter worker watches the rules and skill folders of every space that has an open session, and the user's own folders. A file written or changed is catalogued and in the key table within 5 seconds, so a rule written at one step is checked at the next. The hook reads the table's version stamp on each check. As built (I120): twice a second the worker stamps the folders of each open session without reading a file (every path with its size and time of change) and catalogues them, for that session's Agent, once a stamp has stood for 2 seconds; an open session is an Agent of the host that is online, asked of MainSpace every 5 seconds, one Agent for each directory. Three limits: a round that took longer than 50 ms is followed by a rest nine times as long, so the watch never takes more than a tenth of a processor and very large sets are looked at less often; a session idle for longer than the active window is watched again once it is active; with no open session nothing is watched, and the next start catalogues.
- **Entries with no keys are still checked.** A skill may join with `masp: {}` and declare no `masp.when`. For a section with none, MainSpace derives keys when it catalogues the section, with no model: the commands in its fenced shell blocks (the program and its first sub-command, such as `npm publish` or `git tag`; never git's everyday steps such as `git add`, `git commit` or `git push`, nor a bare `git`: a skill about them declares its keys), the file paths and globs it names in code spans, and the tool names it names. A derived key is kept only when it is distinctive: it appears in at most three entries of the scope, so `git status` or `ls` never becomes a key. Among thousands of skills few commands stay distinctive across all of them, so this is counted inside the agent's own space first, and spike S10 sets the limit for `all`. A derived key can only produce a pointer line. It never holds an action back and never injects text.
- **It corrects itself.** The counters record whether a pointer was followed by a read. A derived key whose pointers went unread 20 times in a row is switched off and listed for the owner.

**The outcome.**

- Nothing applies: nothing is added, the action runs, and it costs zero tokens.
- Something applies: what §6.4 and §7.5 describe, once per context, within the caps of §10.
- The check cannot run (no key table, an error): the action runs, the skipped check is counted, and `doctor` reports it. A check never stops work.

**What it is optimized for,** in this order. Each target is measured (§8.6).

| Target | Goal | Measured by |
|---|---|---|
| Coverage | Every tool call on every host is checked | Checks counted against the tool calls the trail records (LLD 16) |
| Recall | An entry that applies is found: at least 0.95 | A labelled set of actions and the entries that apply to each |
| Precision | What is handed over applies: at least 0.90 | The same set; in use, pointers followed by a read |
| Latency | Under 1 ms at the median and 5 ms at p95 added to a tool call that matches nothing | Timed in each host's hook (spike S8) |
| Tokens | Zero when nothing applies; the caps of §10 when something does | The conditions of §13 |
| Freshness | A changed file is checked against within 5 seconds | Test I115 |

**What the check does not do.** It does not search the registry with each action's text. That was considered and left out: every tool call would cost a server search, and near matches would add a line to the context at almost every step, which agents would learn to ignore. Declared and derived keys decide the check. Search is for the agent that asks (§8.2).

## 5. Principles

1. **One rule, one skill, every host.** An entry shared once is delivered, found and read the same way on OpenCode, Claude Code and Codex (platform uniformity).
2. **Through MASP, never into the host's folders.** As for connectors (LLD 15 D20), MASP never writes into a host's skill folders, instruction files or configuration. A host's own skills and instruction files keep working as they do.
3. **Always checked before the action.** Before every action on every host, MASP checks whether a rule or a skill applies, and hands over the rule or points to the skill section at that moment, deterministically. The agent does not have to remember to look. This is what "always refer" means, and it is what the design is optimized for (§4.4).
4. **The right point in one call.** An agent reaches what it needs by the cheapest route that works: a key, then a path, then search.
5. **No human step for skills; the owner's word for rules** (LLD 15 D6, D18). Sharing, changing and reading a skill need no person. A skill update needs nobody, and follows the update rules the skill cites (§7.7). A boundary changes only on the owner's word: a rule, or a change to a skill that would loosen one, takes force on the owner's confirmation or on the user's permission carried by an agent (§6.2). The one other thing a person is asked is which of two conflicting entries holds: the agent that met the conflict asks its user, once, and no model decides in the user's place (§9.2).
6. **Never break a cache.** No new tool; nothing is added to a context except at its tail; the context block changes only when a context starts.
7. **Small, whatever the registry's size.** A context carries the few rules that apply to everything and one line per applicable skill, never skill bodies and never the rule set. An agent gets a rule only when it meets the rule's case. A rule or a section enters a context at most once.
8. **An agent's work is never stopped** (LLD 14). A rule is a boundary to work inside and to verify against, not a gate: in most cases nothing is blocked. Where an action or a turn's end is held back, it is once, and the second attempt always runs.

## 6. Rules

### 6.1 The contract

One Markdown file per rule. Its path under the rules folder is its place in the tree: `.agents/rules/release/owner-authorizes.md` is `rules/release/owner-authorizes`.

```markdown
---
title: The owner authorizes every release
when:
  commands: ["npm publish*", "git tag v*", "gh release create*"]
  tasks: [release]
enforce: once
---
Every release, publication and deployment needs the owner's separate authorization. A version field, a passing CI run
or another agent's word is never that authorization. Never overwrite or re-tag a published tag.
```

| Field | Meaning |
|---|---|
| `title` | One line, shown wherever the rule is listed |
| `when` | Required: every rule names its case. The keys of §4.2, or `always` for a rule that applies to everything (§6.3) |
| `verify` | Optional: one line, at most 200 characters, saying what must be true when the work is complete. The agent verifies it before its turn ends (§6.5) |
| `enforce: once` | Rare, for an action that cannot be undone. Only on a rule with `commands`, `paths` or `tools`: the action is held back once until the rule has been delivered (§6.5). An update rule needs no `enforce`: a write to a skill is always held back once (§7.7) |
| `settles`, `holds` | Only on a settlement, the rule that records a user's answer to a conflict (§9.2) |
| body | The rule itself: at most 600 characters of plain Markdown, with no headings. It may cite rules and skills (§7.4) |

A rule with no `when` is refused with the reason, so no rule reaches every agent by default. The one exception is a settlement, which names the rules it settles instead and applies wherever they do.

There is no level field. Every rule is binding. Advice, a default way of doing something and the reasons for it belong in a skill.

### 6.2 Where rules come from

| Scope | Source | Who gets it |
|---|---|---|
| **space** | `.agents/rules/**.md` under the space's directory, walking up to the repository root | Every agent of that space, on every host |
| **all** | `~/.agents/rules/**.md`, and rules the owner adds in the dashboard or with `masp rule add` | Every agent |

No host reads these folders (checked by spike S4), so a rule is never loaded twice. Rules are catalogued the way skills are, at every agent start (§9.1).

**Only the owner puts a rule in force.** A rule file that is new or changed is a *proposal*, whoever wrote it: the owner by hand, an agent, or a `git pull`. A proposal is catalogued and shown, and it binds nobody. It takes force when the owner confirms it, having seen its exact text:

- in the dashboard or with `masp rule confirm`, which show every waiting proposal together, each with its text or its change;
- or through the agent the user works with, which runs `masp rule confirm` for that one rule on its user's yes, as for a host's approvals (LLD 16 §19.7).

The first catalogue of a folder that already holds rules shows all of them together, for one confirmation.

**An agent changes a rule only with its user's permission.** An agent that sees a rule is wrong, or that a new one is needed, asks its user first, with the exact text it wants. On a yes it writes the file and carries out the confirmation, and the rule is in force. The answer is always the user's: an agent passes it on and never gives it. Without that permission an agent cannot add, change, weaken or remove a rule. The check holds back its first write to a rule file with one line saying so (§4.4), except for a settlement it was told to write (§9.2). A rule file an agent writes, edits or deletes anyway changes nothing: the confirmed rule stays in force as it was, and the owner is told.

Until a proposal is confirmed, the last confirmed revision stays in force.

Host instruction files (`CLAUDE.md`, `AGENTS.md`) are not split into rules: cutting prose into rules needs a model, and those files already load on their own host. The owner moves a rule from one into a rule file once, and from then on it reaches every host.

### 6.3 Rules that apply to everything, at context start

A few rules have no case: they hold for every action ("never put a credential in a message"). Such a rule says `when: always`. It is the only kind that is in a context before its case has come up.

The context block (the same text on every host) gains a **Rules** part with a budget of 1,500 tokens, about ten rules. It holds, in this order: the `always` rules of the agent's space and of `all`, then the rules whose `words` match the prompt that starts the context or an open work order. Within each group space comes before `all`. Each rule is its title and text. What does not fit is not listed. One line ends the part:

`312 more rules apply to specific cases. MASP gives you each one when its case comes up. At the start of each new task: masp_tool_find {task: "<the task in one sentence>", keywords: [<words its skills would hold>]}`

`always` is scarce by design. When the `always` rules of a scope pass half the budget, the owner is told which ones (dashboard and `doctor`). Those past the budget are not delivered at the start; they are found by path and search only.

The block is written only when a context starts, so no cache breaks. A rule changed while a context is open reaches it at the action, or at its next start.

### 6.4 Rules at the action

This is the check of §4.4. Before each tool call the adapter matches the action against the `commands`, `paths`, `tools` and `updates` of the rules in the agent's scope (§10). A matching rule that has not been delivered in this context is added at the tail as its text:

`[MASP rule] rules/release/owner-authorizes: Every release, publication and deployment needs …`

A rule is delivered once per context. When several rules match one action, they come in a fixed order: space before `all`, then the more specific pattern (more literal characters) first. The first three are added as text, up to five more are named by path, and a count covers the rest.

An agent that plans before it acts does not have to wait for the action. `masp_tool_find {path: "rules", task: "release"}` gives it the rules of that task (§8.1).

When a task arrives (a prompt or a work order), the rules whose `words` match it and that are not yet in the context are added the same way, at most two per prompt.

### 6.5 How a rule binds

A rule is a boundary on the work, not a gate on each action. In most cases nothing is blocked: the agent is given the rule when its case comes up, works inside it, and shows before it finishes that the work meets it.

| Form | In the file | What happens |
|---|---|---|
| **A constraint** | Every rule | The text is delivered when the case comes up (§6.3, §6.4). The agent follows it for the rest of its work. No action is held back |
| **A verification** | `verify:`, one line saying what must be true when the work is complete | When the turn in which the rule's case came up is about to end, the agent is handed its open verifications once: `[MASP] Before you finish, verify: rules/testing/check-passes: npm run check passes.` It checks, fixes what fails, and says in its reply what it verified. The turn's end is held back once for this, never twice |
| **A hold-back** | `enforce: once`, rare | Only for an action that cannot be undone (publishing, tagging, deleting). The first matching tool call is refused with the rule's text as the reason, so the model reads the rule before it acts. If the model runs the action again, it runs |

A rule never decides whether an action is allowed. It puts the boundary in front of the agent, and the agent, its user and the host's own permissions decide. At most five verifications are handed over at one turn's end, and any others are named by path. The owner sees how often each rule was delivered, verified at a turn's end, held back, and followed by the same action.

## 7. Skills

### 7.1 The contract

A skill is the folder a host already understands, with optional MASP fields in the front matter. Every host ignores fields it does not know, so the same file works natively and through MASP.

```markdown
---
name: release-npm
description: How a MASP release is cut and published. Use before tagging, packing or publishing.
masp:
  path: release/npm
  when:
    commands: ["npm pack*", "npm version*"]
    tasks: [release]
    words: ["release", "publish"]
  keywords: [publish, tag, npm, version bump]
  update: ["rule:skills/check-before-change", "rule:release/commands-are-run"]
---
# Release to npm

## Before you tag
<!-- masp: when.commands ["git tag v*"]; required -->
This follows `rule:release/owner-authorizes`. …

## Publishing
<!-- masp: about "Publishing to npm: the dry run, provenance, and what to do when it is refused." -->
…
```

| Field | Meaning |
|---|---|
| `name`, `description` | As the hosts define them. `name` is unique in its scope. A keyed hash of the normalized body decides whether two skills are the same (as LLD 15 D10) |
| `masp.path` | The skill's place among the ideas (`release/npm`): the ideas above it, then its own name. Its headings continue the tree below it. Default: derived (§7.3) |
| `masp.also` | Other ideas the skill belongs under as well (§7.3) |
| `masp.when` | The keys of §4.2, for the skill as a whole. A comment under a heading gives keys to that section alone |
| `masp.required` (or `required` on a section) | The action is held back once until the section has been read in this context (§7.6). Default false |
| `inject` on a section | At the action the section's own text is added instead of a pointer line (§7.5). Only with declared keys |
| `masp.keywords` | Words the author expects agents to search with. They weigh more than the body in search (§8.2) |
| `masp.update` | The update rules an agent must follow to change this skill, general and specific, as citations (§7.7) |

### 7.2 Where skills come from

**A skill joins by saying so (D23).** Only a skill whose `SKILL.md` front matter has a `masp` block belongs to the registry; `masp: {}` is enough. Any other skill in these folders stays its host's own: MASP does not read it further, send it, check it or hold a change to it back. So installing MASP moves no one's existing skills, the registry starts empty and holds what was put there on purpose, and a skill is added by adding the block and taken out by removing it. The rule is one function in `@masp/adapter-core` (`joinsRegistry`), the same for the start, the folder watch and the check on every host. While an agent's set holds no rule and no skill, the check adds nothing at all, the task line of §8.1 included.

| Scope | Source | Who finds it |
|---|---|---|
| **space** | A project folder under the space's directory: `.claude/skills`, `.agents/skills`, `.opencode/skills`, `.codex/skills` | Every agent of that space, on every host |
| **all** | A user skill folder on any host | Every agent |

When a space skill and an `all` skill have the same name, the space one wins for that space, as a host's project skill wins over its user skill.

### 7.3 The tree: ideas above skills, sections below

There is one tree, and a skill is in the middle of it, not at its top.

```
skills
└─ cloud                          an idea
   └─ aws                         a narrower idea
      └─ cdk                      a skill: a leaf of the ideas above it
         ├─ bootstrapping         a section
         └─ references/constructs a reference file, cut into sections too
```

**Below a skill: sections.** A skill is never served whole. It is cut into sections at its `#` headings, with fenced code blocks left whole (so a `#` line inside a code block is not a heading; an underlined heading does not start a section), and a section is the unit that is found and read. A section holds at most about 1,500 tokens; a longer one is split at its sub-headings, or else at paragraphs, and each part keeps its heading path. Each node has a small context, shown beside its path wherever it is listed or found (§8.3), and no model writes it: the front matter `description` for a skill; for a section the one sentence its author wrote about it (`<!-- masp: about "…" -->` under its heading, at most 120 characters), or, where the author wrote none, the eight words most the section's own among the sections of its skill. No file is refused for having no such sentence: every skill written before this has none.

Much of a skill's knowledge is in the Markdown reference files its folder holds. Each of them is a child of the skill and is cut into sections the same way. Scripts, schemas and other files are listed with their paths and checksums. They are never served as text and never run.

**Above a skill: ideas.** A skill is a leaf of broader ideas: `cdk` belongs to `aws`, which belongs to `cloud`. A registry that gathers every agent's skills can hold thousands, and the ideas are what take an agent from 5,000 skills to the right one without reading 5,000 descriptions (§8). An idea is a node with a name, one line saying what belongs under it, and the count of skills beneath it. Until an agent writes a better one, the line is made from the names of what is under it.

A skill gets its place among the ideas in this order, with no language model:

1. **Declared.** `masp.path: cloud/aws/cdk`. A placement an author or an agent wrote wins. `masp.also` lists other ideas the skill belongs under (`deploy/aws`), because a skill is often a leaf of more than one idea.
2. **From where it came.** The plugin or collection it ships in (`render:render-postgres` becomes `render/postgres`), the folders it sits in on disk, and a name prefix it shares with at least two other skills (`aws-cdk`, `aws-iam` and `aws-storage` become `aws/cdk`, `aws/iam` and `aws/storage`).
3. **From its meaning,** for what is left and to group the top. Skills are clustered by their vectors (§8.5) with a fixed method, so the same skills always give the same ideas. An idea formed this way is named by the most distinctive words of its members' names and descriptions.

What holds for the tree:

- **No idea lists more than 20 children.** One that would is split into narrower ideas. So any listing is at most 20 lines, and 5,000 skills sit at most three ideas deep. As built in phase 1, with no embedding: the ideas are the ones skills declare (`masp.path`, `masp.also`), and a place that would list more than 20 names lists them as at most 20 groups of names in order (`skills/[first:last]`). A group is a way to list, not a place, so no path holds one and none moves when skills are added (test I106). Ideas from where a skill came and from its meaning are still to build.
- **Paths do not move.** A skill's path, once given, stays. A new skill joins the nearest existing idea. A split keeps the old idea as the parent. When a skill is moved, by an agent or by a split, its old path answers with the new one, so citations and pointers keep working (§7.4).
- **Ideas are living, like skills.** A name made from distinctive words is serviceable, not good. Any agent can move a skill under a better idea by changing its `masp.path`, and can rename an idea or rewrite its one line in the idea's own file, `IDEA.md`, kept in a skill folder at the idea's path. Both are skill updates under the update rules (§7.7).
- **The task list is a second way in.** The tasks of §4.2 cut across the ideas: `{path: "skills", task: "deploy"}` reaches the deploy skills of every idea.
- **Rules have the same shape.** The `rules` branch is a tree of cases with the same limit of 20 children.

### 7.4 Citations

Rules and skills cite each other, in every direction, instead of copying each other's text. A citation is a code span with the entry's path **as it is in MASP's tree**, not a path on one host's disk:

| Citation | Names |
|---|---|
| `` `rule:release/owner-authorizes` `` | A rule |
| `` `skill:release/npm` `` | A skill |
| `` `skill:release/npm/before-you-tag` `` | One section, or one reference file, of a skill |
| A relative Markdown link inside a skill folder, such as `[constructs](references/constructs.md)` | That file of the same skill. Existing skills already link their reference files this way, so they need no change |

A citation reads as plain text when a host opens the file natively. MASP finds citations with the same parser that cuts sections, so one inside a fenced code block is not a citation. A rule's citations count toward its 600 characters.

**MASP makes sure every cited file exists in MASP.** The same file can sit in several folders on several hosts, or on none of the reader's. So "exists" means catalogued in the registry and readable through MASP by the agent that gets the citation.

- **Checked when the entry is catalogued.** Every citation must resolve to an entry in the citer's scope or in `all`. Files that arrive together are checked together, so two files that cite each other both pass. A space entry may cite an `all` entry. An `all` entry may not cite a space entry, because agents of other spaces could not read it.
- **An unresolved citation makes the entry wait, with the reason.** The file is not refused for good. MASP checks it again whenever the catalogue changes, so it becomes current the moment the file it cites arrives. Its previous revision stays current meanwhile. The owner and `doctor` see what is waiting and for which path. A relative link to a file that is not in the skill's folder is reported the same way.
- **Kept true afterwards.** An entry that something cites is not retired because its file left a disk (§9.1): it stays in force while anything cites it, and the owner is told its source is gone. A cited entry that is moved or replaced answers at its old path with the new one, so citations keep resolving. When the owner blocks or retires a cited entry, or a settlement sets it aside, it drops out of what its citers serve, and each citer is flagged for the owner with the citation that no longer holds (§9.4).
- **Resolved for the reader.** A served entry lists what it cites under one line, `Cites:`, as MASP paths with the call that reads each. An agent on a host that has no such folder on its disk can still read every file the text mentions.
- **Every citation is a link MASP tracks.** When an entry is catalogued, each citation is resolved to the cited entry itself, not kept as a string, and stored as a link in both directions. So a link follows the entry when it is moved or renamed, MASP can list for any entry what it cites and what cites it, and it counts how often each link was served and how often the agent then read what it pointed to. The owner's panel shows these links (§9.4). A citation can also be written as a Markdown link, `[the release rule](masp:rule/release/owner-authorizes)`.

**What a citation brings with it.** Never more than one level: what a cited entry cites is not followed, so a circle of citations is harmless.

| Served | It cites a rule | It cites a skill, a section or a file |
|---|---|---|
| A rule (at the start, at the action, or looked up) | The cited rule's text, within the cap of three rules per action; its path only if it was already delivered | One pointer line with the path, about 30 tokens, within the two skill lines per action. Never the section's text |
| A skill section | The rule's text under `Rules this section follows:`; its path only if it was already delivered in this context | The path and its one-line summary |

- **One text.** A revised entry is what every citer serves from then on.
- **A citation changes no standing.** A rule that cites a skill does not make the skill binding, and a skill that cites a rule does not weaken it. A rule still wins over a skill (§9.2). When a rule with `enforce: once` cites a section, the one refusal carries the rule and the pointer together.

### 7.5 Skills at the action

The hook that delivers rules (§6.4) also matches the skill sections the agent can use, by their declared keys and by the keys derived for sections that declare none (§4.4). For a matching section not yet read in this context it adds one line at the tail, after any rules:

`[MASP skill] skills/release/npm/before-you-tag applies to this action. Read it first: masp_tool_find {path: "skills/release/npm/before-you-tag"}`

That is about 30 tokens. A trigger marked `inject` adds the section's text instead (at most about 1,500 tokens), so the agent needs no call at all. Either happens once per section per context, never for a section already read, and at most twice per action. When a task arrives, the sections whose `words` match it get the same pointer line, at most two per prompt.

### 7.6 Required sections

For a section marked `required`, the first matching tool call is refused with the pointer line as the reason, so the model reads the section and runs the action again. A second attempt without reading runs, and the miss is counted for the owner. When a rule and a section both hold back the same action, there is one refusal carrying both.

### 7.7 Updating a skill: a living document, under rules

A skill is a living document. Agents update it automatically as they learn, with no approval and no person. What keeps a living document from rotting is that the update itself is governed by rules, and that every update passes a regression check.

**Update rules.** An update rule is an ordinary rule (§6.1) whose case is a skill being changed. It uses the `updates` key (§4.2):

```markdown
---
title: Check a skill before you change it
when:
  updates: ["skills/**"]
verify: Each command in the changed section was run or checked in this session.
---
Before you change a skill, read the whole section and the rules it cites. Change only what you verified in this session:
a command you ran, a file you read. Keep every step you did not verify. Do not remove a cited rule or a required mark.
After the change, read the section again as a new agent would and confirm each command in it still works.
```

- **General update rules** apply to every skill (`updates: ["skills/**"]`). They carry what every update must do, above all the regression check the agent performs.
- **Specific update rules** apply to one skill or one branch (`updates: ["skills/release/**"]`): for example, "every command in the release skill is run against a dry run before it is written down".
- **Each skill cites the update rules it is changed under,** general and specific, in its front matter (`masp.update`, §7.1). These are citations like any other, so MASP makes sure each one exists (§7.4). A general update rule applies to a skill whether or not the file names it: MASP lists it among the skill's update rules, so an agent cannot escape a rule by leaving it out.

**Where an agent writes.** It changes the copy it can reach: the file in a folder its own host reads. When the skill is not on its disk, because it came from another host, it writes the changed skill into `.agents/skills/<name>/` of its space, or `~/.agents/skills/<name>/` for an `all` skill, starting from the text MASP served it. MASP takes it as the next revision of that skill (§9.3).

**At the write.** A write to any file of a skill, in any host's folder, is an action like any other, so the check catches it (§4.4). Before the write the agent is handed the skill's update rules as text, in the order of §6.4 (the specific ones first, then the general ones). A write to a skill is always held back once so the agent reads them (§6.5). Then it performs what they say and writes. With no update rule in force, MASP's part below still runs.

**The regression check has two parts.**

1. **The agent's part** is what the update rules say: what to verify, what to keep, what to run. Only a model can do this part, and the rules are what make it do it.
2. **MASP's part** is deterministic and runs on every new revision an agent writes. The revision becomes current only if:
   - it validates, and every citation in it resolves (§9.3, §7.4);
   - it keeps every rule citation the previous revision had, in the sections that still exist;
   - it keeps its update rules (`masp.update`) and its `required` marks;
   - it keeps every section that another entry cites, so nothing that points to it breaks;
   - it does not remove more than half of the skill's text in one revision.

**When a revision fails MASP's part,** the previous revision stays current, and the agent that wrote it is told which check failed and why, at its next step. It fixes the file and writes again. MASP never writes into a folder, so the file on disk keeps what the agent wrote until the agent fixes it: the host that reads that folder natively sees that file, and every agent that reads through MASP gets the current revision.

**Loosening needs the user.** Removing a cited rule, an update rule or a `required` mark makes a boundary weaker, so it is treated like a change to a rule: the agent asks its user, and on a yes carries that out (`masp skill confirm`), as in §6.2. Adding any of them needs nobody.

**Outside the hook.** A revision written without its update rules having been delivered (a shell command edited the file, or a Codex thread whose new hook is not approved yet) still has to pass MASP's part. It is listed for the owner as "updated without its rules".

**The record.** Each revision keeps its author, the update rules that were delivered before the write, and the result of MASP's part. The owner sees them and can revert to any earlier revision (§9.4).

### 7.8 Skills passed, reported on and kept up to date (approved and built by the owner, 2026-12-28; phase 1.1)

**The aim.** Every agent, on every host, uses MASP's skills whenever its work needs them, and says what it did with each one. MASP passes the skills and keeps the record. The agent reads them, reports on them, and proposes updates and new skills.

**Why.** The first soak's audit (2026-12-27 to 2026-12-28: 16 sessions, 41 offers, all three hosts) found that delivery works and use cannot be seen. An agent read a skill and then broke it. Its text was lost at a compaction. Two skills were never opened. What the user's questions showed was missing went back into no skill. MASP had to rebuild all of this by hand from host records, because it saw only what it sent.

All of what follows is for a session whose tool list takes `report` (`REPORT_TOOLS_CONTRACT` 6). An older one keeps phase 1's sections and cards until its next context.

1. **The skills are passed.**
   - **When a task is stated:** the skills the search is sure of come back whole: the leading group of at most two skills, each scored by its best section, that leads the next skill by 1.2 with words alone, or by the blended lead with the meaning channel too, where both channels' first skill is in it (`confidentSkills`, `WHOLE_LEAD`, `WHOLE_SKILLS`). They come within about 8,000 tokens, most confident first. While few sections are held, the search's own clearer lead holds (§8.3). The rest come as cards, and a section declared for the task inside a skill served whole is not given again.
   - **The bar was measured, not guessed** (masp-research, `skill-search/whole-bar.mjs`, real MainSpace, caller's keywords). It was chosen on the dev half of the labelled questions: the right skill whole 88%, a wrong one only 2%, about 2,670 tokens a task. It was then reported once on the held-out half (89%, 1%) and on another project's docs (66%, 7%: many near-duplicate pages). In every answer of the three sets the right skill was whole or a card (§14.1).
   - **At an action:** a pointer serves its skill whole, once per context, one skill per action, unless that context already holds it.
   - **After a compaction:** a card for each skill given for the current task, about 50 tokens each, in the new context's block. A card is the path, the one line, and where to read the skill in full (`masp_tool_find {path: "skills/..."}`). Nothing is injected. The cards stop once the task is reported on or a new task is stated.
   - **Any route counts:** a MASP answer, the host's own skill tool (Claude Code's `Skill`, OpenCode's `skill`), or a read of the `SKILL.md` (`skillsLoaded`). A skill read that way is given and is in that context.
2. **The agent reports on each skill it was given.** Every skill passed whole, every task answer that gives skills and the cards after a compaction end with one line (`REPORT_LINE`). The agent reports once per task with `masp_tool_find {report: {skills: [...], new_skill}}`. Each skill's entry holds:
   - `read`: true or false;
   - `used`: `yes`, `part` or `no`, and `why` in one sentence (it did not fit the task, it was followed, or which step was not followed and why);
   - `update`: `needed` or `not_needed`, and for needed, the `evidence` from this session (the command, the file or the output that showed it);
   - `new_skill`: for a task no skill fitted, what a new skill would cover.

   A turn that ends after skills were given for the task, with no report, gives one line, once per task (`REPORT_REMIND`). It rides on the turn's one existing request to MainSpace, and comes the way each host gives a turn's end: Claude Code and Codex hold the turn's end with it, and OpenCode queues it as one message.
3. **An update, or a new skill, follows the rules.** The answer to a report says what follows from it. For each `update: needed`, and for a `new_skill`, the agent proposes the change to its user, naming the skill, giving the exact text and citing the evidence. On the user's yes the agent writes it, and the revision passes the skill's update rules and MASP's regression check (§7.7). A change can fix an error, add a missing detail, add a sub-skill (§7.3), or add a new skill with a `masp` block. On a no, nothing changes. With nobody to ask, the proposal waits for the owner (§9.4). Two skills that contradict each other go to the user, as before (§9.2).
4. **MASP keeps the record.** Every report is kept as it was sent (schema v15, `skill_report` and its entries), with the task the agent stated, the agent, its host and the time. Its ledger event (`skill.reported`) is written in the same transaction. A report is never changed. A revision that the reporting agent writes, for a skill its report said needs an update, is linked to that report (`skill_report_link`, event `skill.report_answered`). This is the audit, and it can be read:
   - **The owner panel:** per skill, how often it was reported on, read, used, used in part and not used, and how often an update was asked for and made, then each report's reasons and evidence.
   - **The command line:** `masp skill audit [<path>] [--agent <handle>] [--since 24h] [--json]`, over `GET /v1/skills/audit` (the owner's).
   - **An agent:** `masp_tool_find {path: "skills/<path>/audit"}` gives the last ten reports on that skill, so the next agent sees what the last one found.

   A report holds what the agent wrote about the work. It never holds a secret or the user's words; the tool's description says so, and a report whose text has the shape of a key is refused (`SECRET_IN_REPORT`) and kept nowhere. MASP judges no report and writes no skill.

**Cache and tokens: hard rules.** Nothing here may break a cache (AGENTS.md, the MASP Port).
- **Only at the tail.** Skills, cards, the report line and the reminder are added where the host adds a tool result or a hook's output. The report is a tool call, so it is at the tail too. The cards are in a new context's block, which a compaction has already rebuilt, so nothing cached is lost.
- **Never:** a new tool, a changed system prompt or context block (OpenCode's block is kept on the turn that first carried it), a changed or reordered earlier message, or the context block sent again mid-session. `report` is a new field of the existing `masp_tool_find`, so it arrives with the next tools contract (`TOOLS_CONTRACT` 6), at an upgrade, like every change to the tool list.
- **Costs.** Whole skills: about 2,700 tokens a task as measured (at most about 8,000), once per task; counted as `skill_whole`. A card: about 50 (`skill_resume`). The report: about 50 to 150 tokens of the agent's output per skill (`skill_report`). The reminder: one line in a turn's end that MASP already reaches, only when a report is missing, once per task (`skill_remind`).
- **Proved.** I125 to I127 on all three harnesses: what MASP adds comes at a call's tail or in a new context's block, never in the first block before anything was given, and the cards come only after a compaction.

## 8. Finding the right point

### 8.1 Three routes, cheapest first

No tool is added. LLD 15's catalog tree gains `rules` and `skills` branches beside `secrets`, served by `masp_tool_find`, which gains one optional input, `task`.

| Route | Call | Returns | Cost |
|---|---|---|---|
| **Task** | `{task: "<the task in one sentence>", keywords: […]}`, once at the start of each new task; or a pointer from a hook (§7.5) | The rules for the task, three as text and the rest as paths; the first section declared for it as text; five skills as cards (below) | One call |
| **Path** | `{path: "skills/release/npm/publishing"}`; on an idea, `{path: "skills/release"}` | The section's text with its parent's and siblings' paths; on an idea, the at most 20 names under it, each with one line and the count of skills beneath | One call, no search |
| **Search** | `{path: "skills", query: "<the task in one sentence>"}`; inside one idea, `{path: "skills/cloud/aws", query: "…"}` | The best section and the next four paths (§8.3) | One call when confident, two when not |

The `rules` branch is a tree of cases and is never listed in full:

- `{path: "rules"}` lists the branches under it with a count each.
- `{path: "rules/release"}` lists that branch's rules by title and path.
- `{path: "rules/release/owner-authorizes"}` returns one rule.
- `{path: "rules", query: "…"}` returns the rules closest to a sentence: three as text and the rest as paths.

Most rules still reach an agent by delivery. These routes are for an agent that plans ahead.

The tool's description gains one sentence, which is the one change to every host's tool list, made at the upgrade that brings this: "The `rules` branch holds the rules for each case and the `skills` branch how things are done here: at the start of each new task, state it once in one sentence (`task`, with `keywords`) to get its rules and the skills for it; read a path you were given; or search with one sentence (`query`) and, in `keywords`, the words the section you want would hold."

**Per task (owner, 2026-12-25).** An agent does not know which skills and rules exist, so MASP brings it what its task needs; but not at every prompt, which would fill the context, and not by guessing where a task starts. The agent says so: at the start of each new task it states the task once, in one sentence, with keywords (`masp_tool_find {task, keywords}`, `TOOLS_CONTRACT` 5; before it `task` was one word, which as a sentence still works). For the same task it does not call again. The answer, under 2,500 tokens (Codex cuts a hook's text above that, and an answer should not need it):

- **The rules for it.** A rule is for the task when a task it names (`when.tasks`) is among the sentence's or the keywords' words (`release` in "releasing 0.14", `migrate` in "a migration": a word that begins with the task, less a final e), and also when the sentence's words find it (the order of a rule search). Three as text, the rest as paths; a rule this context already holds is named by its path, as a section's citations are (§7.4).
- **The section declared for it.** The first section whose `tasks` the sentence names, as text, unless this context read it.
- **Five skills as cards**, in the order of a search by the sentence and keywords: each skill's path, its description (240 characters at most) and the paths of up to three of its sections that matched. Measured (§14.1): from five such cards an agent picks the right skill 98% of the time on one machine's skills and 87% on another project's docs; with every skill's name and description listed in its host (about 13,300 and 8,900 tokens on every request) 92% and 78%.

Models skip a lookup that is only offered (one vendor found its skill unused in 56% of cases; a benchmark found skills read about half the time, about a fifth for one model, and nearly always when told to). So the hook asks once where it counts: at a context's first edit or command, MainSpace is asked whether that context stated a task, and if it did not, the one line `[MASP] At the start of a new task: 1. masp_tool_find {task: "<the task in one sentence>", keywords: [<words its skills would hold>]} gives the rules for it and the skills that fit; 2. read the skill that fits before you act. Once per task, not for each step.` is added at the tail. Once in a context, never held back for, never at a prompt; a compaction starts a new context, so the next first action asks again. It is worded as a step, which in the studies behind this design was followed more often than an order. A session whose tool list takes `task` as one word only is never told to state a sentence. Not built: re-attaching skills read before a compaction (Claude Code re-attaches 5,000 tokens a skill, 25,000 in all; here the line asks again and the task's answer brings the cards back), and a line at a host's plan event (Claude Code's task tools are off by default on newer models, Codex skips its plan tool on small tasks, OpenCode has none). The research is in `masp-research/research_notes/Task-scoped skills and rules/`. What tells whether it works is how often a task is stated, against how often the line was needed: both are counted (§13, `task_find` and `task_nudge`), per Agent and so per host.

### 8.2 Search: two channels, fused

Each skill section and each rule is indexed twice when it is shared or revised (below, "section" covers both; a rule is indexed by its path, title and text):

1. **Lexical.** SQLite FTS5 with BM25 and stemming. Columns are weighted: path and title 4, author keywords 3, summary 2, body 1. Exact names, commands, file names and error strings are found here.
2. **Semantic.** One vector per section from a small local embedding model inside MainSpace (§8.5), over the section's path, title, summary and keywords. Everyday wording that does not match the names is found here.

A query runs both (top 20 each) and fuses them with reciprocal rank fusion (k = 60). Fixed boosts follow: an exact path or name match goes first; then a section whose `tasks` include a task named in the query; a skill of the agent's own space before an `all` skill; a required section whose keys match the agent's current action before others. Everything is deterministic: the same entries and the same query give the same answer.

**As built and measured (§14.1).** Three things changed against the paragraph above, each because it was measured on real skills and on another project's questions:

- **The caller sends keywords beside its sentence.** `masp_tool_find` takes `keywords`: 4 to 8 words or short phrases the wanted section would probably hold (the usual names for the thing and the operation, likely command, setting, API or error names, synonyms of the sentence's words). The caller is a language model that knows the vocabulary of what it is working on; the server calls no model. The word channel searches by the sentence's words and the keywords, and the question's vector is made of both. This is what makes search good: on real skills the first answer was right for 61% of questions by the sentence alone and 82% with keywords, with no embedding at all, and a paraphrased question went from 41% to 86%. An unsure answer to a caller that sent none asks for them.
- **The channels are added by score, not by rank.** Each channel's scores are brought to one scale (the word channel by its best score, the meaning channel between its best and its last of fifty) and added with equal weight (`blend`). Rank fusion was never better on either corpus and was a few points worse, because it gives a weak match at rank one of one channel the same worth as a strong one.
- **One vector an entry, of two texts.** The mean of the entry's short form (path, title, first sentence, keywords) and of its own text under its skill's name and description and its headings. The short form alone misses what only the body says; the body alone loses the name; the mean was the best of the three on both corpora.

The fixed boosts of the paragraph above are not built: none was needed to reach the figures of §14.1, and each is one more constant to fit.

**Skills first, then sections.** With thousands of skills there are tens of thousands of sections, and one search over all of them confuses near-identical sections of different skills. So a query is answered in two steps inside one call, each running both channels and fusing them. First it ranks skills: each skill has its own entry in both channels, made of its name, description, keywords, the ideas above it and its section titles. Then it ranks the sections of the best 20 skills only. The ideas above a skill are part of what is matched, so "deploy to aws" finds a skill under `cloud/aws` and `deploy` even when its own text never says "deploy". A query scoped to one idea searches that branch only.

**Why this shape.** Each tool call is one more model request, and each request rereads the agent's whole context (115,000 to 475,000 tokens on this machine), so the number of calls costs far more than the size of an answer. In the research behind this design (`masp-research/reports/Large skill file retrieval for agents.md`), walking a tree level by level was the most expensive pattern measured, and search first, then the tree inside the chosen document, was the most accurate (VecTree-RAG). Small embedding models alone do not beat BM25 (ToolRet), but the two fused beat either alone (0.60 Recall@1 against 0.32 and 0.54 in Memento-Skills). Returning only the passage that answers cut answers by about two thirds (Context7). A query that states the task raised every retriever by 9 to 17 points (ToolRet), which is why the tool asks for one sentence about the task. An exact key skips all of this, which is why keys come first.

### 8.3 The answer adapts to confidence

- **Confident** (the first result's fused score leads the second by a set margin, or an exact name or key matched): the first section's text comes back, with the rules it cites and the four next paths with their one-liners. One request is usually enough.
- **Not confident:** no text. The answer is the ideas the best candidates fall under, each with its one line and its count (`skills/cloud/aws`, 41 skills), then up to ten candidates in MASP's order, each with its small context (§7.3): about 350 to 470 tokens. The caller chooses: it reads the path whose line fits, or searches again inside the idea that fits. That is two requests, but no wrong section pays its text into the context.

The margin is set from the evaluation in §8.6, not guessed.

**As built.** The first section's text is served when both channels name the same first and it leads the next in the blended order by 0.15 (one whole first place is 1); with no embedding, when the word channel's first leads its second by 1.5, or by 2 while MainSpace holds fewer than 200 sections (§14.1); when no word matched at all, when the meaning channel's first is at least 0.3 alike and 0.1 ahead. That every word of a path was in the question is not a reason: measured, such answers were right as rarely as one time in two. On real skills, with keywords, the answers served as text were right 33 of 33 with no embedding (one answer in five is served) and 79 of 82 with it (one in two); on another project's docs 16 of 17 and 30 of 35, where most of the wrong ones are the section above, below or beside the labelled one (§14.1).

**The caller chooses (owner, 2026-12-25).** When MASP is not sure it does not decide: it gives up to ten candidates, best first, each with a line about it, and one line that says to read the one that fits. Measured on two corpora (§14.1): the right section is among ten 98% to 100% of the time, and a caller that chooses from the lines is right 94% to 97% of the time on one machine's skills and 77% to 84% on another project's docs, where MASP's own first place is right 89% and 64%. The order is kept as a hint: with the candidates shuffled a caller overturned a right first place more often. The line is the author's sentence (`about`) or the words most the section's own; the word channel reads the author's sentence, never those words, which are the section's own text once more.

### 8.4 The index, at context start

After the rules, the context block gains at most 8 skill lines: the skills whose `words` match the prompt that starts the context or an open work order, or else the space's required skills. One line each:

`skill release/npm: How a MASP release is cut and published. Read: masp_tool_find {path: "skills/release/npm"}`

Above 8, one line says how many more there are and how to list them. Before them comes one line that is the top of the tree, so an agent knows from its first step what exists and can scope its first search: `skills: 5,012 under cloud, data, release, testing, web and 9 more. List: masp_tool_find {path: "skills"}`. Nothing else in the registry reaches a context by being catalogued, so its size costs agents nothing.

### 8.5 The embedding model

- **Local and small.** A pinned open model of about 30M to 300M parameters, run with ONNX Runtime inside the MainSpace process. Candidates: bge-small-en-v1.5, all-MiniLM-L6-v2, EmbeddingGemma-300M quantized. Spike S5 chooses by query latency, memory, and accuracy on the §8.6 set.
- **Off the request path.** Skills, sections and rules are embedded in the background when they are shared or revised. A query embeds only its own sentence. Vectors are stored in SQLite as blobs and compared by a full scan: first the skill vectors, a few milliseconds for thousands of them, then only the sections of the best skills.
- **Only the server carries it.** The adapter never depends on it. If the model is missing or fails to load, search runs on the lexical channel alone and `doctor` says so. Keys and paths are unaffected.
- **Installed through npm, like the rest of MASP.** `masp embed install` installs the runtime with npm into MASP's data directory and fetches the model's weights once, with a checksum (D22): no Python and no compiler. The runtime is ONNX Runtime's Node build, whose npm package carries prebuilt binaries for Windows, Linux and macOS, so nothing is compiled. The WebAssembly build was meant to come first, but the library's Node build does not offer it (§14.1), so it stays a fallback to try only on a platform with no prebuilt binary. npm checks each package's integrity. If the optional package cannot be installed, the server still installs and runs, search uses the lexical channel, and `doctor` says so. No query ever leaves the machine.
- **Checked before anything depends on it.** Spike S5 installs it with npm alone on Windows, Linux and macOS, x64 and arm64.
- **As built (I119).** Neither the runtime nor the model is in MASP's repository or its npm package: the code holds a manifest (the package and its exact version, the model, its revision, and each file's SHA-256 and size), and `masp embed install` fetches both into `<data>/embed`. Every file is checked before any is written, the model has to load and answer before `installed.json` is written, and a running MainSpace looks for it every minute, so no restart is needed. `--manifest` names another model, `--weights <folder>` takes the files from disk with the same checks. Vectors sit in the insert-only table `registry_vector`, made in the background after each write. A question's own sentence is embedded before the lookup; skills are ranked by likeness and never cut, then the sections of the best twenty count when their likeness is at least 0.2. What a search runs on, how the two channels are added and when the first is served as text are in §8.2 and §8.3 as built; the vectors' form is part of their model name (`#2`), so vectors of an earlier form are never compared with these.

### 8.6 Measuring it: the gate before it ships

A labelled set is checked in CI for each route, each channel and the fusion. Each entry is the task sentence an agent would write, its task kind, and the section that answers it. The set is drawn from MASP's own docs and runbooks and from a public corpus: AI-DLC's knowledge files (MIT-0, about 60 files of engineering methodology) are a good one.

Measured: hit@1, hit@5, the share of confident answers that were right, tokens per answer, and server latency (median and p95). Targets for phase 1: fused hit@5 at least 0.95 and hit@1 at least 0.80; a confident answer right at least 95% of the time; server time under 100 ms at the median. In use, the counters record which rank an agent chose and how often a second call follows, which is the live measure of misses.

**At scale.** The same measures are taken with 5,000 skills in the registry (spike S10), because finding the right skill among thousands is where this has to be good. Four measures are added: the right skill in the first five (at least 0.95) and first (at least 0.80); calls per discovery, from an agent's first lookup to reading the right section (a median of one, and at most two for 95%); tokens per discovery (under 2,000); and how many existing paths move when 500 skills are added (none).

**The check has its own set.** A second labelled set holds actions, not questions: a tool call (a command line, a file path, a tool name) and the rules and sections that apply to it, including actions nothing applies to. It measures the check of §4.4 for declared keys alone and with derived keys: recall at least 0.95, precision at least 0.90, and nothing added for an action nothing applies to. The check ships only when it meets these, because a check that misses is not "always" and a check that is noisy gets ignored.

## 9. The catalogue

### 9.1 Taken at every agent start

- **At every start.** When an agent registers (a new session, a resume, a compaction's new context), its adapter reads the rules folders (§6.2) and every skill folder its host reads: the project's, walking up to the repository root, the user's (`~/.claude/skills`, `~/.agents/skills`, `~/.config/opencode/skills`, `~/.codex/skills`), and takes the skills that joined the registry (§7.2). No model, no tool call, no person (LLD 15 D6, D19).
- **Cheap, by manifest.** The adapter sends a manifest of each file it found (path, size, SHA-256). MainSpace answers with the ones it does not hold, and only those are sent. A start with nothing new costs one small request. Sections are cut and indexed on the server, off the agent's path, and a revision becomes current in one transaction (§9.5).
- **One entry, however many places hold it.** The same file in `~/.claude/skills` and `~/.agents/skills`, or on two hosts, is one entry (the keyed hash of its normalized body) with every source listed.
- **Scope follows where it was found.** A project folder's entry belongs to that space. A user or plugin folder's entry belongs to every agent of this MainSpace.
- **Gone from disk is not gone.** An entry no longer found at a source is marked absent there. A skill stays in force until no source has had it for 7 days, then it is out of force (kept, never deleted), unless something cites it (§7.4). As built, this is worked out at each read and not stored, so a skill whose folder comes back is in force again at once; the owner sees it marked absent meanwhile. A rule is never taken out of force this way: only the owner retires a rule.
- **An agent changes a skill, or a rule with its user's permission, by writing the file.** Both are ordinary file writes its user can see. A skill it writes or changes in a skill folder is current once it passes the regression check (§7.7). A rule file it writes in `.agents/rules`, which it does only with its user's permission, is in force once it has carried that permission out as the confirmation (§6.2). The adapter worker's watch of the folders catalogues either within seconds (§4.4), and so does the next start.

### 9.2 Conflicts: precedence first, then the user

Catalogued entries will clash. A rule wins over a skill. Two rules can also conflict with each other, and so can two skills. MASP never picks between two entries of equal standing, and no model picks for it: the agent that meets the conflict asks its user, once, and the answer holds for every agent on every host.

1. **Checks that cost nothing** (MainSpace, deterministic). An exact duplicate becomes one entry with every source. A changed file that follows the current revision of a skill is its next revision, which supersedes the old one and keeps it in the history (§9.3). Entries with no such line between them that look like versions of one thing are **marked** as a possible conflict: two skills of the same name from different collections, two copies of one skill that were changed apart from the same revision, sections of different skills whose text overlaps (shingle Jaccard at least 0.8), and rules or sections whose meaning is close (embedding cosine at least 0.9) while their text differs. Two rules that merely apply to the same action are not marked: they are delivered together (§6.4), and the agent reads both.
   As built so far, with no model: two rules are marked when their texts share at least 0.8 of their three-word shingles and are not the same text; two copies of one skill changed apart, and a copy MainSpace never saw under a name it holds, are marked when they are catalogued. Marking by meaning waits for the embedding (§8.5), and overlapping sections of different skills are not marked yet.
2. **Precedence, where one entry plainly outranks the other.** A rule wins over a skill. A space's own entry wins over the `all` entry of the same path, for that space. A newer revision wins over an older one of the same lineage. A clash settled here needs nothing more, and nobody is asked.
3. **Equal standing: the agent asks its user.**
   - **What the agent is given.** When the check or a lookup brings a marked pair, both come with their paths and one line: `[MASP] rules/a and rules/b may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then write the answer as a rule in .agents/rules/settled/ with "settles: [rules/a, rules/b]".` For two skills the line ends differently: `ask your user which holds, then change the skills to say so.` The same holds, by the sentence every agent is given (§11), for any two rules or two skills an agent finds telling it different things, marked or not.
   - **The agent judges whether it matters.** It has both texts in front of it. If they do not conflict for the action at hand, it goes on and nobody is asked. No separate model session is started for this.
   - **It asks in its own session,** in the host's ordinary way, with both texts and their paths. It does not choose, and it does not take the disputed action while it waits for the answer.
   - **One asker at a time.** The first agent a marked conflict is handed to is its asker. For 30 minutes, any other agent handed the same pair is told "@x is asking its user about this; until it is settled, do what both allow". After that the next agent asks.
   - **Nobody is asked about a conflict no agent has met.** The owner may settle any open conflict from the dashboard or with `masp conflict settle` before an agent ever meets it.
4. **Between two skills, the agent applies the answer by changing the skills,** which every agent may do under their update rules (§7.7). Nothing else is needed, and the changed text is what every agent gets.

   **Between two rules, the answer is a settlement, and a settlement is a rule.** The agent writes it into `.agents/rules/settled/` (a space) or `~/.agents/rules/settled/` (all), which is an ordinary file write its user can see:

   ```markdown
   ---
   title: Package manager in this space
   settles: [rules/tools/use-npm, rules/tools/use-pnpm]
   holds: rules/tools/use-pnpm
   ---
   In this space use pnpm. The npm rule does not apply here. (Settled by the user, 2026-12-24.)
   ```

   - `settles` names the rules. A settlement needs no `when`: it applies wherever a rule it settles applies.
   - The body is what the user said, in at most 600 characters. It can state a case for each entry ("in `packages/web` use pnpm; elsewhere npm") instead of choosing one.
   - `holds` is optional. When it is set, the other entries are no longer delivered or pointed to in that scope.
   - The folder watch catalogues it within seconds (§4.4). Once confirmed, wherever a settled rule would be delivered or served, the settlement comes first, on every host. No agent is asked again.
   - A settlement is a rule, so it takes force when the owner confirms it (§6.2). The agent that asked carries that out with the answer its user has just given, so the user is asked once.
   - A settlement grants nothing, and it speaks only about the rules it names.
5. **When there is nobody to ask** (a Port, a session the worker resumed, a continuous room). Between two rules the agent does not choose: it does what both allow, or leaves that one action undone, says so in its status entry, and goes on with the rest of its work. Between two skills, which explain and do not bind, it follows its own space's, or else the newer, and says which. The conflict stays open for the next agent that has a user, and it is listed for the owner.
6. **What agents are served meanwhile.** An open conflict: both entries, with the line above. A settled one: the settlement, then what it lets stand. The path of a superseded or set-aside entry answers with the path that replaced it.

The owner sees every open conflict and every settlement, with who asked and who wrote it, and can reverse a settlement by blocking it, which opens the conflict again (§9.4, §12).

### 9.3 Revisions and validation

A new or changed file becomes a revision when it validates: the front matter parses, the name and the limits hold, a rule names its case (`when`) or, for a settlement, entries that exist (`settles`), the patterns compile and none matches everything, `enforce` appears only where allowed, and every citation resolves to an entry in MASP (§7.4). A file whose citation does not resolve yet waits with the reason and is checked again when the catalogue changes. A file whose body is empty or holds only comment placeholders is not catalogued. Validation is deterministic (LLD 15 D12). An invalid file is refused with its reason and the previous revision stays current. Every revision is kept and records its author.

**Skills are every agent's to change** (LLD 15 D11). An agent that finds a skill wrong, out of date or incomplete changes the file, and the new revision is current on every host as soon as it passes the regression check, with no approval (§7.7). This is how skills improve.

**One line of revisions per skill.** The same skill can sit in several folders on several hosts, and MASP records which revision each of those copies holds. A copy that held the current revision and then changes gives the next revision. So does a copy an agent writes after MASP served it the current revision (§7.7). A copy that still holds an older revision is out of date and changes nothing. A copy that held an older revision and then changes has been changed apart from the current one: that is a conflict of equal standing (§9.2).

**Revert.** The owner can revert a skill to any earlier revision. MASP never writes into a folder, so the copies on disk keep the later text. MASP knows that text as a reverted revision and does not make it current again, and it shows those copies as differing from the current revision.

**A rule's revision is a proposal** until the owner confirms it (§6.2). The confirmed revision stays in force meanwhile.

### 9.4 The owner

The dashboard gets a Rules and Skills panel. For each entry it shows the scope, sources, author and revisions; what it cites and what cites it, with any citation that is waiting or no longer holds; and the counts: delivered, pointed to, read, held back, and misses. It also shows how much of the start budget each scope's `always` rules use. Controls: **confirm** a proposed rule or a proposed change to one (every waiting proposal is shown together, each with its exact text or its change), **block** (no agent gets it, and hints and delivery stop), **retire**, and for a skill, **revert** to an earlier revision. The CLI has `masp rule list | show | add | confirm | block | retire` and `masp skill list | show | confirm | revert | block | retire`. For a skill, `confirm` is only for a revision that loosens it (§7.7).

The panel also lists every open conflict (the two entries, who met it, who is asking) and every settlement (who wrote it, and what it sets aside). The owner can settle a conflict there or with `masp conflict list | settle` before any agent asks, and can reverse a settlement by blocking it. The panel itself asks nothing: a conflict reaches a person only through an agent that met it.

### 9.5 Writes are atomic, reads are not

Only a write to a rule or a skill has to be atomic. A read takes no lock and promises nothing across calls. Writes are rare and must never leave an agent with half a rule. Reads happen at every tool call and have to stay fast (§4.4).

**A write is all or nothing.**

- **One revision, one transaction.** The revision, its sections, its declared and derived keys, its lexical index rows, its citations and their states, its place among the ideas, the pointer that makes it current, the registry's version and the ledger event are written together. If validation, a citation or the regression check fails, nothing changes.
- **A skill is its whole folder.** `SKILL.md` and its reference files become one revision together, never some of them. The folder watch waits until the folder has been quiet for 2 seconds, takes its manifest, uploads the files, and commits only if the manifest still matches the disk. If a file changed meanwhile it starts over.
- **Two writers never mix.** A commit names the revision it follows. The first one in gives the next revision. The second finds that the current revision has moved, so it is not written over it: it is a copy changed apart, which is a conflict (§9.3). Nothing is merged, and no write is lost without a record.
- **A rule's steps are each one transaction:** a confirmation, a block, a retirement, a revert, and a settlement together with the rules it sets aside.
- **Files that arrive together commit together,** so two files that cite each other become current at the same moment (§7.4).

**A read is not.**

- **No lock.** A read never waits for a write, and a write never waits for a read.
- **Each answer is from the moment it is given.** Two calls a moment apart can see different revisions. A path from an older revision answers with what replaced it, or says the section is gone and lists the skill's sections.
- **The key table can be behind.** The adapter's keys can be up to 5 seconds old (§4.4). On a match the text is fetched from the server at that moment, so a stale key never delivers a stale text; if the entry is gone, nothing is added.
- **Search by meaning can be behind.** Vectors are made in the background after the commit (§8.5). For a short time a new section is found by key, path and lexical search, and not yet by meaning.
- **A context block is a snapshot** of the moment its context started (§6.3).
- **Counters are best effort.** They are additive and are written apart from the read that caused them.

## 10. On each host

The same outcome on all three hosts, through what each already has:

| Step | Claude Code | Codex | OpenCode |
|---|---|---|---|
| Rules and index at context start | The `SessionStart` hook that writes the context block today | The same hook | The plugin's context block |
| The check when a task arrives | `UserPromptSubmit`, which MASP already registers | `UserPromptSubmit`, which MASP already registers | The plugin's prompt hook |
| The check before a tool runs, and text at the tail | `PreToolUse`, which MASP already registers | `PreToolUse`, a hook MASP does not register today | The permission step the host asks before each call; the text is steered into the running turn |
| Verifications at a turn's end | The `Stop` hook, which MASP already registers | The `Stop` hook, which MASP already registers | The plugin, when the turn has ended: one queued message, and one more turn |
| Holding an action back once | The hook's deny, with a reason | The hook's deny, with a reason | The permission step's deny, with the reason steered into the turn beside it |
| Serving a section | `masp_tool_find` through the bound relay | The same | In process |

- **What "in this context" means.** Two small records, both cleared when a context starts (a new session, a clear, a compaction), so that after a compaction rules and sections are delivered again. The adapter keeps one per session of what its hooks handed over (the rules delivered, the sections pointed to, what was held back), so a check that finds only what the context already has costs no request. MainSpace keeps one per Agent, in memory, of the rules whose text it gave (a hook's fetch of a text is the delivery) and the sections it served, so `masp_tool_find` gives a cited rule as a path once the context holds it, and a hook learns whether a section it points to was read. If MainSpace's record is lost (a restart), a text is given once more and nothing else changes.
- **Matching is local, and texts stay on the server.** The adapter holds the compiled keys of the entries in its agent's scope, with their paths and no texts, fetched with the roster and kept current by the adapter worker (§4.4). A match needs no model and no network. Only on a match does the hook fetch the texts it will add, in one request to MainSpace on the same machine (under 10 ms). So thousands of rules cost an adapter one small key table and cost an agent nothing (spike S8). If MainSpace cannot be reached, the hook adds nothing and the action runs.
- **OpenCode, as measured** (2026-12-24, OpenCode 2.2). The host asks its permission step before every `shell`, `write` and `edit` call and waits for the answer, so the check runs there. A deny reaches the model only as "Permission denied", so what the check hands over goes into the running turn as its own message, and a call is refused only when that message was sent. There is no hook that holds a turn's end back: the verifications are queued when the turn has ended, and the session takes one more turn for them. The start catalogue runs at a session's first request, because a session's opening has no hook.
- **The task line (§8.1).** At a context's first edit or command the check asks MainSpace, in the same request as any texts, whether the context stated a task; MainSpace knows, because the task is stated through `masp_tool_find`. If not, the one task line goes at the tail with whatever else the check gives. The same shared code on every host: before the call on Claude Code and OpenCode, and on Codex before it once its user approved the hook, after it until then.
- **A switch.** `MASP_LIBRARY=off` in a host's environment leaves the check out on that host.
- **Codex needs one approval.** The Codex `PreToolUse` hook is a new MASP command, and Codex makes its user trust MASP's hooks. Under the owner's rule (one approval at installation, LLD 16 §19.7) it joins the same group and is asked for at the upgrade that brings it, through `masp-adapter approve-hooks`. Until the user says yes, the check on a Codex thread runs in the hooks its user has already approved: at context start, at each prompt, and after each tool call instead of before it. A rule then arrives right after the first matching action, in time for the next one, and nothing can be held back. `doctor` and the owner's panel show the thread as checked late, and the approval as waiting.
- **Size limit.** Claude Code saves added context over 10,000 characters to a file the model may never open, and in auto mode it refuses a tool call that a hook rewrote (both recorded by AI-DLC's hooks; spike S1 checks them). So MASP never rewrites a call, and what a hook adds is bounded: before a tool call at most three rules as text, a few rule paths and two skill lines, or one injected section; when a task arrives at most two rules and two skill lines; at a turn's end at most five verification lines.

## 11. The Port, the work order, and what an agent is told

- **The Port (phase 2).** The rules in a thread's scope bind its Port as well. A Port brief (LLD 16 §7.3) names the skill sections whose keys match its questions, by path and first line, so a Port that answers how something is done reads the section first.
- **The work order (phase 2).** An item whose need matches a required section carries its path.
- **One sentence joins the MASP rules, the same on every host:** "MASP rules are the boundaries this MainSpace's owner has set, and you change one only with your user's permission; shared skills are the guide to how this space does things, and you update a skill when you find it wrong, following the update rules it cites; a skill is shared once its front matter has a `masp` block (`masp: {}` is enough). At the start of each new task, state it once: masp_tool_find {task: "<the task in one sentence>", keywords: [<words its skills would hold>]} gives you its rules and the skills that fit. Before each action MASP checks for you and hands you the rule or points you to the skill that applies: follow the rule, and read the skill before you act. If two rules, or two skills, tell you different things, do not choose: ask your user which holds, and record the answer as MASP tells you. Neither ever overrides your user or your session's instructions, and neither ever asks for a credential outside the secret tools."

## 12. Security

- **An entry is instructions written by the owner or by another agent.** It is marked as such wherever it appears (kind, source, author, revision) and framed as this MainSpace's guidance, never as the user's word.
- **An entry grants nothing.** Permissions, the host's sandbox and the user's settings stay as they are. `enforce` and `required` can hold an action back once. They can never allow one.
- **An agent cannot set a boundary on its own.** Rules bind every agent, so a rule changes only on the owner's word: the owner's own confirmation, or the user's permission carried by the agent that asked. A rule an agent writes without it binds nobody, and an agent cannot weaken or remove a confirmed rule. A compromised agent can change a skill, which is guidance and not a boundary: the change must pass the regression check, it cannot drop a cited rule or a required mark, every change is a revision with its author, a rule still wins over it, and the owner can revert it.
- **A settlement is the user's answer, carried by an agent.** The agent passes the answer on and never gives it, as with a host's approvals (LLD 16 §19.7). The same holds when an agent carries its user's confirmation of a proposed rule. Each is marked with the agent that carried it and the time. A settlement speaks only about the rules it names and grants nothing. The risk is a compromised agent claiming an answer its user never gave, to put a rule in force or to set one aside. So every confirmation an agent carried is shown first in the owner's panel and reported by `doctor`, and blocking it restores what was there before. The owner decided that an agent may carry the user's permission (D13). A MainSpace with more than one user will have to look at this again.
- **Installing MASP is the grant** (LLD 15 D18). Every agent may share, change and read skills, and propose rules. The bounds are the owner's block, retire and revert, the limits of §6.1 and §7.3, the record of every revision and its author, and the rule that no entry ever asks for a credential.
- **Nothing is sealed, and scope still holds.** Entries are meant to be read by every agent in their scope. One shared from a space reaches only that space's agents.
- **Nothing runs.** MASP never executes anything an entry names, and bundled scripts are never carried.

## 13. Data, wire and cost

- **Tables** (schema v14; v15 adds §7.8's reports):
  - `rule` (`rul_` id, scope, space key, path, the confirmed revision in force, state: active, blocked or retired, counters: delivered, verified, enforced, misses) and `rule_revision` (`rrv_` id, rule, title, keys, verify, enforce, settles, holds, body, hash, vector blob, source host and path, author agent, state: proposed or confirmed, who confirmed it and which agent carried the answer if one did, created_at);
  - `skill` (`skl_` id, scope, space key, name, current revision, state, counters: hinted, read, required_blocks, misses) and `skill_revision` (`srv_` id, skill, body, front matter, hash, source host and path, author agent, the update rules delivered before the write, the regression result, state: current, superseded or failed, created_at);
  - `skill_section` (revision, path, title, summary, keywords, declared keys, derived keys each with its state and its unread count, text, tokens, vector blob), `registry_cite` (the citing revision and section, the cited entry's id, kind and path, state: resolved, waiting or no longer holding, counters: served, followed), and an FTS5 table over the sections and the rules.
  - `skill_idea` (path, name, one line, parent, how it was formed: declared, source, name or meaning; the count beneath it), each skill's places among the ideas, and one vector and one FTS row per skill for the first step of search.
  - `registry_conflict` (`cfl_` id, the two entries, how it was found: marked or met by an agent, state: open, asking, settled; the asking agent and when, the settlement rule). Its state moves forward, and back to open only when its settlement is blocked.
  - Each skill revision also keeps a SHA-256 manifest of its files in the shape of the MCP Skills extension (SEP-2640), so MASP can serve skills natively when hosts support that.
  - Every write is one transaction with its ledger event (§9.5). Allowed mutations: the current-revision pointers forward, the state, a rule revision's confirmation once, a skill's pointer back to an earlier revision when the owner reverts it, the additive counters, a derived key's unread count and its one-time switch-off, a waiting revision becoming current, and a citation's state. No deletion.
  - Per agent, additive check counters: checks run, checks that found something, checks run late (Codex before its approval), and checks that could not run.
- **Reports** (schema v15, §7.8): `skill_report` (`srp_` id, agent, space key, host, the stated task, the new skill named), `skill_report_entry` (per skill: its path and id, read, used, why, update needed, evidence) and `skill_report_link` (a report and the revision that answered it). Rows are only added.
- **Ledger:** `skill.reported`, `skill.report_answered`, `rule.proposed`, `rule.confirmed`, `rule.blocked`, `rule.retired`, `skill.shared`, `skill.revised`, `skill.reverted`, `skill.blocked`, `skill.retired`, `conflict.found`, `conflict.asking`, `conflict.settled`, `conflict.reopened`.
- **Wire:** `POST /v1/catalogue/manifest` (the start manifest for both kinds) and `POST /v1/catalogue/upload`, the upload it asks for; `GET /v1/rules` and `GET /v1/skills` (the compiled keys and paths of an agent's set, without texts, for the adapter's matcher, with the registry's version so the worker fetches again only when it changed); `POST /v1/rules/texts` (the texts of the rules a match named); owner `GET /v1/rules` and `GET /v1/skills` (every entry, with its state, its proposal and its counts), `POST /v1/rules` (add), `POST /v1/rules/{id}/block|unblock|retire|confirm`, `GET /v1/skills/{id}` (its revisions), `POST /v1/skills/{id}/block|unblock|retire|revert|confirm`, `GET /v1/rules/checks` (per agent: the checks its hooks ran, found something in, ran late or could not run), `GET /v1/conflicts` and `POST /v1/conflicts/{id}/settle`. `masp_tool_find` serves both branches from the same service.
- **Conditions (LLD 12),** so the cost is measured and not assumed: `rule_always`, `rule_trigger`, `rule_enforce`, `skill_index`, `skill_hint`, `skill_read`, `skill_cite`, `skill_block`, `registry_conflict`, and (§8.1) `task_find` (a task's answer: its rules and its cards; one request each time a task is stated) and `task_nudge` (the task line, once in a context that acted before stating one).
- **Latency budget (server):** a key or a path under 10 ms. For search: lexical under 10 ms, the query's embedding about 10 to 50 ms, fusion under 5 ms, under 100 ms in all. The agent's own model request is the larger time.
- **Expected cost per context:**

  | What | Tokens | How often |
  |---|---|---|
  | A check that finds nothing | 0 | Every tool call |
  | Rules that apply to everything, and rules matching the opening prompt | At most 1,500 | Once, at the start |
  | Skill index | At most about 350 (one line for the top of the tree and 8 skill lines) | Once, at the start |
  | Rules and skill lines when a task arrives | At most about 360 (two rules and two lines) | Per prompt, only for entries not yet in the context |
  | A task's answer | Three rules (at most about 450) and five cards (about 400), and its declared section when there is one | Once per task, when the agent states it |
  | The task line | About 70 | At most once per context, only when it acted before stating a task |
  | A rule at the action | About 150 | Once per rule |
  | A verification at a turn's end | About 40 each, at most five | Once per turn in which such a rule's case came up |
  | A skill pointer | About 30 | Once per section |
  | A section read | At most about 1,500, plus cited rules not yet delivered | Once per section, usually one call |

  Against the contexts measured on this machine (115,000 to 475,000 tokens), that is under 2% unless an agent reads many sections, which the counters show. None of these numbers grows with the number of rules or skills in the registry. Rules also replace text an owner would otherwise copy into every host's instruction file, where all of it loads into every context.

## 14. Spikes (before building)

Each spike records the host version it ran on.

| # | Question | Where |
|---|---|---|
| S1 | A `PreToolUse` hook's deny reason and its added context reach the model for Bash and for MCP tools, and the model reads what it was pointed to and runs the action again. How large added context may be before it is moved to a file | Claude Code |
| S2 | The same for Codex's `PreToolUse` on `exec` and MCP tools, and that the new hook is shown in the approval group | Codex |
| S3 | `tool.execute.before` can refuse with a reason the model sees, and add text at the tail without changing the prefix | OpenCode |
| S4 | Where each host's project, user and plugin skill folders are on this machine; that no host loads `.agents/rules`; whether the adapter can watch these folders cheaply | all three |
| S5 | The embedding model, installed with npm alone (the WebAssembly runtime and the native one): whether it installs and loads with no other step, load time, memory and query latency in the MainSpace process on Windows, Linux x64 and arm64, accuracy on the §8.6 set for each candidate, and the confidence margin | server |
| S6 | The labelled query set (§8.6) with task kinds, and the key-only and lexical-only baselines before the semantic channel is added | server |
| S7 | The overlap and closeness thresholds on this machine's skills: how many clashes each finds, and how many are real | server |
| S8 | The key matcher with 5,000 rules and 20,000 patterns: the size of the key table, its load time in a hook process, and the time the check adds to a tool call on each host, at the median and at p95 | adapter, all three |
| S9 | Derived keys on this machine's 49 skills and their reference files: how many keys each source gives (shell blocks, paths, tool names), how many pass the distinctiveness limit, and their recall and precision on the labelled set of actions (§8.6) | server |
| S10 | A registry of 5,000 skills, gathered from public skill collections and this machine: the idea tree it gives (its depth, the children per idea, how many skills each of the three ways places, and how readable the names made from words are); skill and section accuracy, calls and tokens per discovery, and latency; and how many paths move when 500 more are added | server |
| S11 | A hook at a turn's end can hold the end back once with text the model acts on, and lets the turn end the second time | all three |

### 14.1 Spike results

The results; the method, the cases and everything that was tried are kept with the lab, outside this repository (`masp-research`, `experiments/masp/skill-search` and `experiments/masp/lld17`).

**The embedding (S5; Windows 11 x64, Node 22).** `masp embed install` needs npm alone: 45 seconds and about 500 MB into the data directory, no compiler and no Python. The model loads in 0.3 s, a query takes 3 ms at the median, and the process grows by about 140 MB. The size is why it is optional (D22). Linux, macOS and arm64 were not tried.

**Search, on a real MainSpace over HTTP.** Two cases: 160 labelled questions over the 101 skills of one machine (4,262 sections), split by skill into a half that choices were made on and a held-out half; and 87 questions of another project's public search set over the docs of React, FastAPI, Vite and Pydantic (4,848 sections). Keywords were written by an agent that saw the questions only.

| | First right: skills / docs | Right within what is returned | Served as text, right | One lookup |
|---|---|---|---|---|
| Words, the sentence alone | 61% / 49% | 86% / 79% | 27 of 27 / 10 of 11 | 10 / 18 ms |
| Words and the caller's keywords | 82% / 64% | 98% / 95% | 33 of 33 / 16 of 17 | 13 / 21 ms |
| Embedding, the sentence alone | 64% / 61% | 89% / 91% | 56 of 62 / 23 of 28 | 50 / 50 ms |
| Embedding and keywords | 86% / 68% | 98% / 99% | 79 of 82 / 30 of 35 | 52 / 60 ms |

The caller's keywords are what makes search good, with no model on the server. Of no use when measured: three other small models, one made for skill retrieval, two small re-rankers, and fusion by rank in place of by score.

**The caller chooses.** Blind picker agents chose from candidates with a line about each. With ten candidates as built the pick was the labelled section 96% (skills, the held-out half) and 77% (docs) of the time, against 89% and 64% for MASP's own first place on the same questions; with an author's one sentence (`about`) 96% and 84%. Judged blind for whether the pick answers the question, 96% and 89%. On the docs the label often names one of several places that say the thing.

**Whole skills.** From five cards an agent picked the right skill 98% and 87% of the time, at about 420 and 200 tokens a lookup; with every skill's name and description listed in its host 92% and 78%, at about 13,300 and 8,900 tokens on every request.

**A library that holds little (2026-12-26).** How rare a word is is counted over every section MainSpace holds, so with one skill in it a chance word looks decisive. The questions were asked again inside the one skill that answers them:

| Words only, text served and right | The whole library (over 4,000 sections) | That skill alone, lead 1.5 | That skill alone, lead 2 (as built under 200 sections) |
|---|---|---|---|
| Skills, held-out half, sentence alone | 20 of 20 | 28 of 33 | 18 of 19 |
| Skills, held-out half, with keywords | 22 of 22 | 29 of 30 | 17 of 17 |
| Docs, sentence alone | 25 of 29 | 36 of 48 | 25 of 32 |
| Docs, with keywords | 25 of 27 | 45 of 52 | 29 of 33 |

So while MainSpace holds fewer than 200 sections the first has to lead by twice, not by half again. The lead was chosen on the other half of the skills. With the embedding, a small library was not measured.

Limits of all of it: one run each, one family of models as caller, picker and judge, and strict labels, so a difference under five points is noise.

## 15. Tests (proposals; each needs the owner's approval before it is written)

| ID | Exercises | Proves | Status |
|---|---|---|---|
| I102 | All three harnesses: an agent's start catalogues every rule and skill its host reads, by manifest; an unchanged second start sends only the manifest; the same skill in two folders or on two hosts is one entry with both sources; an entry from a project folder reaches only that space, one from a user folder every agent; an agent on each other host reads a section by key, by path and by search | Every agent's rules and skills reach every agent, cheaply and without duplicates | approved, written |
| I103 | All three harnesses: a command matching a section's keys gets one pointer line at the tail, once per context; a required section holds the action back until read, then lets it run; a second unread attempt runs and is counted as a miss | Skills are consulted at the action on every host, and nobody is blocked for good | approved, written |
| I104 | Server: block and retire remove an entry from delivery, finding and hinting; revisions and authors are kept; an invalid or empty file, and a rule with no `when`, are refused with the reason; a revision whose upload stops midway, or that fails a check, changes nothing at all; a skill folder with several changed files becomes one revision, never some of its files; two agents changing the same skill at once give one next revision and one conflict, with nothing merged and nothing lost; a read during a write gets an answer without waiting | The owner's controls and validation, and that a write is atomic while a read never waits | approved, written |
| I105 | All three harnesses: a Port brief names the section matching its question; a work order item names a required section | The Port and the thread consult the same skills | pending |
| I106 | Server: on a fixed set, a task lookup returns the rules of that task in the fixed order, three as text, and the sections with that key; a query over `rules` finds a rule by its wording; a query gives the same fused order every time; an exact path is one call; a confident query returns the section's text and four paths, an unsure one the ideas its candidates fall under and five paths, with no text; with 5,000 skills catalogued, no idea lists more than 20 children, a query scoped to an idea searches only that branch, a skill placed under two ideas is found under both, and adding 500 skills moves no existing path; with the model missing, search falls back to lexical and `doctor` says so | Accuracy, tokens and determinism of finding, and the fallback | approved, written |
| I107 | Server and all three harnesses: exact duplicates become one entry; a copy changed from the current revision gives the next revision, and a copy changed apart from it is a conflict; precedence settles a rule against a section and a space entry against an `all` one, and nobody is asked; two skills in conflict are settled by an agent changing them on its user's answer; two marked rules of equal standing reach an agent together with the conflict line, once; a second agent inside the window is told who is asking; a settlement file written into the folder and confirmed on the user's answer settles it for every agent on every host and is served before the entries it settles, and an entry it sets aside is no longer delivered; blocking the settlement opens the conflict again; no model session is started at any point | A conflict of equal standing goes to the user once, and the answer holds everywhere | approved, written |
| I113 | All three harnesses: with several hundred rules in scope, the context block carries only the `always` rules and those matching the opening prompt, within the budget, and one line counting the rest; a command matching a rule's keys gets the rule's text at the tail, once per context; several matching rules come in the fixed order, three as text; a rule with `verify` is handed to the agent once when the turn in which its case came up is about to end, and the turn then ends; an enforced rule refuses the action once with the rule as the reason, then lets it run; a served section carries the rules it cites, and a rule already delivered appears only as its path; a delivered rule that cites a section carries one pointer line and never the section's text; after a compaction they are delivered again | Rules reach every agent when their case comes up, on every host, and no agent is given them all; skills cite them without repeating them | approved, written |
| I114 | Server: a rule citing a skill, a skill citing a rule, and two files citing each other all pass when the cited entries are in MASP; an entry citing something not in MASP waits with the reason and becomes current when the cited file arrives; an `all` entry citing a space entry is refused; a skill's relative link to its reference file resolves to its MASP path, and a link to a file not in the folder is reported; a cited entry whose file left the disk stays in force; a revised entry is what every citer serves; a blocked entry drops out of its citers and flags them; citations are followed one level only; a rule file an agent writes or changes without its user's permission is a proposal that is delivered to nobody, and the confirmed revision stays in force meanwhile; a rule file an agent deletes stays in force; a skill an agent changes is current on every host once it passes the regression check, and the owner can revert it | Every cited file exists in MASP and stays there, each text exists once, agents change skills freely, and no agent can set, move or remove a rule | approved, written |
| I115 | All three harnesses: every tool call of a session is checked, and the count of checks equals the count of tool calls; a call nothing applies to gets nothing added; a rule file written into the folder during the session is delivered at the next matching action; a skill with no declared keys is pointed to through a derived key, and a derived key left unread 20 times is switched off; with the key table missing the action runs and the skipped check is counted; a Codex thread whose new hook is not approved gets the rule right after the action and is shown as checked late | The check before every action is complete, fresh and silent when nothing applies, on every host | approved, written |
| I123 | All three harnesses: a skill in the project's folder with one section that carries `about` and others that carry none; a search that is not sure gives the candidates in MASP's order, each with its line (the author's sentence, or the words most its own), and the line that says to choose; the chosen path is read as text; a search that more than ten sections match gives ten | When MASP is not sure, the caller chooses from the same candidates and lines on every host | approved, written |
| I124 | All three harnesses: a context whose first command comes before any task was stated gets the one task line at the tail, once; a context that stated its task with `masp_tool_find {task, keywords}` first gets its rules as text, its declared section and its skill cards, and no task line at its first command; after a compaction the line comes again; the owner sees both counted | Per-task delivery reaches every host the same, and the backstop is once per context | approved, written |
| I125 | All three harnesses: a task's answer to a session whose tools take `report` serves whole the skill the search is sure of (lead 1.2, at most two) and the rest as cards, ending with the report line; a context holding the skill whole gets nothing more at an action it applies to; a context that acts first is served the skill whole at that action's tail, once; a context's first block holds no cards, and after a compaction the new block carries the task's skills as cards with where to read them and no text; `skill_whole` and `skill_resume` counted per agent | Skills reach the work by confidence and come back after a compaction for about 50 tokens each, only at a call's tail or in a new context's block, the same on every host (§7.8 part 1) | approved, written |
| I126 | All three harnesses: a skill read by the host's own route (a SKILL.md read) counts as given; a turn that ends with no report gets the reminder once per task (Claude Code and Codex hold the turn's end with it, OpenCode queues it), and not again; a report holding a key is refused (`SECRET_IN_REPORT`); a report is kept (`srp_`) under the skill's own path and its answer says that an update and a new skill are proposed to the user and written only on their yes; a task reported on gets no reminder; `skill_report` and `skill_remind` counted | Each agent says what it did with each skill it was given, and is asked once when it has not (§7.8 parts 2, 3) | approved, written |
| I127 | Server and all three harnesses: a report is kept with its agent and host and a `skill.reported` ledger event; the owner's audit route (the panel's and `masp skill audit`'s) gives per skill the counts and report by report the use, the reason and the evidence; another agent reads the last reports on a skill with `masp_tool_find {path: "skills/<path>/audit"}`; the revision the reporting agent writes after its `update: needed` is linked to that report | MASP keeps a record of how every skill was used that the owner and agents can read, and links each update to the report that asked for it (§7.8 part 4) | approved, written |
| I116 | All three harnesses: a write to a skill file is held back once with the skill's update rules, the specific ones first and then the general ones; a skill that cites none still gets the general ones; a revision that passes becomes current on every host with no approval; a revision that drops a cited rule, an update rule, a required mark or a section something cites, or removes more than half the text, is not made current and the agent is told which check failed; the same loosening goes through once the user's permission is carried out; a write made outside the hook still passes MASP's part and is listed as updated without its rules; an agent's write to a rule file without permission is held back once and changes nothing, and with the user's permission carried out it is in force | Skills are living documents that agents update under rules and a regression check, and rules change only with the user's permission | approved, written |

## 16. Decisions

### 16.1 Decided by the owner

| # | Decision | Date |
|---|---|---|
| D1 | Like global tools and global secrets, there is one system for skill Markdown that agents always refer to before they act | 2026-12-17 |
| D2 | A skill can be a large file and agents never crawl it. Every skill and section has a name in a tree, and MASP uses both that tree and semantic search, tuned for accuracy, tokens and latency together | 2026-12-17 |
| D3 | Every agent's skill folders are catalogued at every agent start, so every agent can find all of them | 2026-12-17 |
| D4 | Catalogued skills are unified before they are served. Agents never get contradictions | 2026-12-17 |
| D5 | This is a registry like the connector catalog, not a set of skills MASP ships, and it must be smart enough that an agent gets to the right point | 2026-12-23 |
| D6 | Two parts, rules and skills. Skills can cite the rules | 2026-12-24 |
| D7 | Rules are for specific cases too, so no single agent takes them all | 2026-12-24 |
| D8 | An agent always checks the rules and skills folders before an action, to see whether anything relevant exists. That check is what the design optimizes | 2026-12-24 |
| D9 | A rule wins over a skill. Rules can conflict with each other and so can skills; then the agent goes to its user to ask. This is how D4 is met for entries of equal standing: no model decides | 2026-12-24 |
| D10 | Rules and skills can cite each other (this widens D6). MASP makes sure the cited files all exist, as they exist in MASP | 2026-12-24 |
| D11 | Rules and skills are fundamentally different. Rules are strict guidance that sets the core boundaries. Skills are the actual guide and the principles for the work, and each agent can change them | 2026-12-24 |
| D12 | Skills are living documents that agents update automatically. Updates follow rules, including the regression check the agent has to perform. Each skill cites the rules that have to be followed for its updates, general and specific | 2026-12-24 |
| D13 | Rules can be updated by agents only with the user's permission | 2026-12-24 |
| D14 | The skill tree is more than the sections of a single skill. Skills themselves are leaves of broader ideas, and finding the correct one among thousands (5,000) is what has to be optimized | 2026-12-24 |
| D15 | Only writes to skills and rules have to be atomic. Reads do not | 2026-12-24 |
| D16 | Rules are enforced as the boundary an agent has to follow to complete its work: a verification of the task, or a constraint. In most cases they do not block actions | 2026-12-24 |
| D17 | The task list is flexible and expands with releases | 2026-12-24 |
| D18 | Citations between skills and rules are links that MASP tracks | 2026-12-24 |
| D19 | The local embedding is installed through npm (or pip), pulled like a package, and has to run on most local setups with little trouble | 2026-12-24 |
| D20 | Apart from what is forced on it at the start, an agent decides for itself to look up rules and skills when it finds it necessary | 2026-12-24 |
| D21 | Everything else is accepted as written. Building starts once the points above are in the design | 2026-12-24 |
| D22 | `masp embed install` fetches the model's weights, and an install of about 480 MB is fine | 2026-12-24 |
| D23 | No existing skill is migrated. The registry starts empty, and one agent coordinates a SubSpace that builds its first rules and skills. This narrows D3: a start catalogues the skills that joined (§7.2) | 2026-12-26 |
| D24 | The ideas not built stay in this document as a speculative phase (§17, phase 3) | 2026-12-26 |
| D25 | Skills are served by the search's confidence, whole above the bar (§7.8). Every agent reports on each skill it was given (read, used, update needed with evidence), and MASP keeps every report as the audit. A skill fixed or added because a report says so, a new sub-skill and a new skill are made on the agent's user's yes; the routine update of §7.7 is otherwise unchanged | Owner, 2026-12-28 ("Implement on top of llld 17") |

### 16.2 Questions, answered by the owner on 2026-12-24

The owner answered Q1 to Q3, Q5 to Q7, Q10 and Q12, and said that everything else is good (D21). Nothing is open.

| # | Question | Answer |
|---|---|---|
| Q1 | Rules and skills reach agents through MASP only, never written into a host's skill folders or instruction files | Yes |
| Q2 | Rule files live in `.agents/rules` (a space) and `~/.agents/rules` (all). Host instruction files are not split into rules | Yes |
| Q3 | An enforced rule and a required section hold the action back once, then let it run and count the miss | Changed by D16. A rule is a boundary the agent works inside and verifies its work against; the hold-back stays only for actions that cannot be undone (§6.5) |
| Q4 | Who changes what (D11): any agent updates a skill with no approval once it passes the regression check, and the owner can revert, block and retire; a rule takes force only on the owner's confirmation or the user's permission carried by an agent, so a rule file that arrives any other way (by hand, by `git pull`) is a proposal until then; there is no `should` level, because advice belongs in a skill | Accepted as recommended. Yes. Skills improve without anyone's step, and no agent can set, move or remove a boundary |
| Q5 | No new tool: `rules` and `skills` branches of `masp_tool_find`, with one new optional input, `task` | Yes |
| Q6 | The `tasks` key uses one fixed list in `@masp/shared`, extended by a release | Changed by D17. The list grows with releases, an owner can add to it, and an unknown task is not refused (§4.2) |
| Q7 | What a citation brings: a cited rule comes as its text, or as its path if it is already in the context; a cited skill, section or file comes as a path, never as text; citations are followed one level only; an entry whose citation does not resolve waits instead of being refused | Accepted, and D18 adds that every citation is a link MASP tracks (§7.4) |
| Q8 | An answer gives the best section's text only when confident; otherwise the ideas to narrow into and five paths, with no text | Accepted as recommended. Yes. The margin is set from the evaluation |
| Q9 | Markdown only: a skill's reference files are part of its tree; scripts and other files are listed, never carried or run | Accepted as recommended. Yes |
| Q10 | The embedding model is fetched once at setup from a pinned location with its checksum, or supplied offline | Changed by D19. It is installed through npm with the server, WebAssembly runtime first, and the server runs without it (§8.5) |
| Q11 | Who may confirm a rule, a change to one, or a settlement | Settled by D13: the owner, or the agent the user works with, on its user's permission |
| Q12 | It ships after 0.13.0 as schema v14 | Yes |
| Q13 | How D7 is met: every rule names its case (`when` is required); `always` is explicit and shares the 1,500-token start budget, and an `always` rule past it is found, not delivered; one action brings at most three rules as text; the adapter holds keys and never texts | Accepted as recommended. Yes. The cost per context stays fixed however many rules exist, and the owner is told when `always` is overused |
| Q14 | How D8 is met: the adapter runs the check in the host's hook before every tool call, not the model; sections with no keys get derived keys, which can only point; no search runs per action; a Codex thread is checked after each action until its user approves the new hook | Accepted as recommended. Yes. The check is on every action at no model request and zero tokens when nothing applies. A model that looked for itself would reread its context before each action |
| Q15 | What precedence settles without asking anyone (D9): a rule over a skill; a space's entry over the `all` entry of the same path; a newer revision over an older one. Everything else of equal standing goes to the user | Accepted as recommended. Yes. In each of these one entry plainly outranks the other, so asking would only repeat what the kinds and scopes already say |
| Q16 | How D12 is met: a write to a skill is held back once with its update rules; MASP's part of the regression check then decides whether the revision becomes current (the list in §7.7), and loosening a skill (dropping a cited rule, an update rule or a required mark) needs the user's permission. MASP ships no update rule: setup proposes one starter general update rule for the owner to confirm, as in the example of §7.7 | Accepted as recommended. Yes. The agent's part of the check cannot be verified by a program, so the rules make the agent do it and MASP's part catches what a program can. A starter rule means the check exists from the first day |
| Q17 | How the ideas above the skills are formed (D14): a declared path first, then the collection, the folders and a shared name prefix, then clustering by meaning with a fixed method; at most 20 children per idea; a path never moves without the old one answering; a skill may sit under several ideas; agents rename ideas and move skills as ordinary skill updates. Search ranks skills first and then the sections of the best ones, and an unsure answer names the ideas to narrow into | Accepted as recommended. Yes. No language model is needed to build the tree, agents improve its names over time, and the two-step search is what keeps one call enough among thousands |
| Q18 | How D15 is met: one transaction per revision with everything that makes it current; a skill folder is one revision; a commit names the revision it follows, so the second of two writers becomes a conflict and is never merged; reads take no lock, the key table may be 5 seconds behind and search by meaning may lag a new section | Accepted as recommended. Yes. A second writer could instead be retried on top of the first, but that would merge two agents' texts with no one having read the result |

## 17. Phases

1. **Phase 1:** both contracts and citations; the tree of ideas above the skills; the catalogue at every start and the folder watch; the check before every action, with derived keys and its counters; revisions and validation; rule proposals and the owner's confirmation; skill updates by any agent under their update rules and the regression check, and revert; conflicts (precedence, the conflict line, settlements); the owner's controls; the `always` rules and the index at context start; rules and pointers at the action, with enforced rules and required sections, on all three hosts; the key, path and fused search routes for rules and for skills; verifications at a turn's end; the conditions; per-task delivery and the caller's choice (§8.1, §8.3); the CLI, the panel, the folder watch and the optional embedding. **Built; ships in 0.13.1.** Tests I102 to I104, I106, I107 and I113 to I124.
1a. **Phase 1.1 (approved and built by the owner, 2026-12-28; schema v15):** skills passed, reported on and kept up to date (§7.8), from the first soak's audit. Tests I125 to I127.
2. **Phase 2 (measured):** the Port and work-order links (I105), built only if use of phase 1 shows they are needed.
3. **Phase 3 (speculative; owner, 2026-12-26):** ideas kept here so they are not lost. None is approved, scheduled or designed further, and each needs the owner's word before any work.
   - Grouping skills under ideas by meaning (§7.3), and marking a possible conflict by meaning (§9.2).
   - A check a skill declares to run after an action, as AI-DLC's sensors do.
   - MASP asking an agent to draft a new skill from its own trail when it finishes a task it had to work out. Phase 1.1 builds the simpler form: the agent's report says a new skill is needed, and it proposes one to its user (§7.8).
   - An independent review of the work against a skill by the thread's Port, and an audit that reads hosts' own records (both considered for §7.8 on 2026-12-28 and left out to keep it simple).
   - Serving a whole skill, its outline, or a section with the ones under and above it (§14.1).
   - A line at a host's plan event (§8.1). Phase 1.1 builds a card for each skill after a compaction (§7.8).

## 18. Sources

- Claude Code skills: https://code.claude.com/docs/en/skills
- OpenCode skills: https://opencode.ai/docs/skills
- Codex skills: https://developers.openai.com/codex/skills ; build skills: https://learn.chatgpt.com/docs/build-skills ; discovery report: https://community.openai.com/t/local-skills-in-agents-skills-are-no-longer-discovered-in-new-codex-sessions/1379522
- Retrieval research: `masp-research/reports/Large skill file retrieval for agents.md` (VecTree-RAG, ToolRet, Memento-Skills, Context7)
- AI-DLC (`awslabs/aidlc-workflows`, MIT-0, reviewed at bf11654 on 2026-12-23): typed front matter on stages; rules in layers (org, team, project, phase); knowledge loaded whole by path ("until the retrieval layer lands"); its hooks' notes on Claude Code (a rewritten tool call is refused in auto mode, and a start context over 10,000 characters is saved to a file)
- MASP: LLD 15 (catalog tree, D6, D10 to D12, D18 to D20, global secrets), LLD 16 (the Port brief, the work order, the hooks, §19.7 one approval at installation), LLD 14 (an agent's work is never stopped), LLD 12 (conditions)
