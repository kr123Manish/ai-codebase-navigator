# Decision Log

Format: Problem · Alternatives · AI recommendation · User decision · Reasoning · Consequences.
Status values: PROPOSED (awaiting user) · ACCEPTED · REJECTED · SUPERSEDED.

---

## D-001 — How the product orchestrates the AI workflow
**Status:** ACCEPTED (2026-12-16, user approved all proposals D-001…D-005 together)

**Problem:** The product must analyse, plan, wait for approval, edit files, run tests and review —
with controls that are visible and verifiable.

**Alternatives:**
1. **Own orchestrator on the Claude Messages API** — deterministic state machine in our code; each stage
   is one LLM call or a bounded tool loop with tools *we* define (read-only during exploration).
2. **Claude Agent SDK** (Claude Code as a library) — built-in Read/Edit/Bash, hooks, permissions.
   Fastest path to a capable coding agent.
3. **Claude Managed Agents** (Anthropic-hosted loop + sandbox, beta) — hosted container, but the target
   repo is local and would have to be uploaded/mounted; adds beta dependency and session costs.

**AI recommendation:** Option 1. The assignment is judged on *controlled, explainable* AI use; with
option 1 every permission, gate and transition is our own testable code. Option 2 would ship faster
but the interesting control logic becomes configuration of someone else's harness, and its built-in
Bash/Write tools need careful lockdown. Option 3 doesn't fit a local repo or the deadline.
Honest cost of option 1: we write the tool loop and guards ourselves (~half a day).

**User decision:** Accepted as recommended (2026-12-16).

---

## D-002 — Persistence
**Status:** ACCEPTED (2026-12-16, user approved all proposals D-001…D-005 together)

**Alternatives:** SQLite · JSON files per run (`.navigator/runs/<id>/run.json` + `audit.jsonl`) · in-memory only.
**AI recommendation:** JSON files. Single user, a handful of runs, and the audit log is naturally
append-only JSONL that a reviewer can open directly. SQLite adds a dependency without a query need.
**User decision:** Accepted as recommended (2026-12-16).
**Consequences:** No concurrent-write safety beyond one-process; acceptable for MVP.

---

## D-003 — How code changes are applied
**Status:** ACCEPTED (2026-12-16, user approved all proposals D-001…D-005 together)

**Alternatives:** (a) LLM gets a write tool and edits freely · (b) LLM returns edits as structured data
(path + search/replace blocks or full content), server validates and applies · (c) LLM returns a unified diff.
**AI recommendation:** (b). Server checks each path against the approved list and the guard before
writing; search/replace fails loudly if the anchor text doesn't match (catches hallucinated code
context). Unified diffs from LLMs are frequently malformed. All writes on a new git branch → reversible.
**User decision:** Accepted as recommended (2026-12-16).

---

## D-004 — Models
**Status:** ACCEPTED (2026-12-16, user approved all proposals D-001…D-005 together)

**Alternatives:** Claude Opus 5.5 for all stages · Sonnet 5.5 / Haiku 5.5 for exploration to cut cost ·
add Gemini as a second reviewer.
**AI recommendation:** Start with `claude-opus-5-5` everywhere (config-driven per stage), measure cost
on real runs, then decide whether to downshift a stage. No Gemini unless a cross-model-review experiment
earns its place — it would be a second SDK, key and failure mode for unclear benefit.
**User decision:** Accepted as recommended (2026-12-16). Revisit after measuring cost on real runs.

---

## D-005 — Ticket input
**Status:** ACCEPTED (2026-12-16, user approved all proposals D-001…D-005 together)
**AI recommendation:** Paste ticket text (and optionally a JSON export) for MVP. Jira MCP is a stretch
goal; it would demonstrate MCP but adds auth and setup risk without changing the core workflow.
**User decision:** Accepted as recommended (2026-12-16).

---

## D-006 — How verification commands are executed
**Status:** ACCEPTED (2026-12-16, implementation detail within the approved CLAUDE.md §4 rules; open to user review)

**Problem:** CLAUDE.md requires `spawn` without a shell. On Windows, `npm`/`npx` are `.cmd` files, and Node
refuses to spawn `.cmd` files without a shell (security fix for CVE-2024-27980). Target-repo tests also run
with our process's environment, which would contain `ANTHROPIC_API_KEY`.

**Alternatives:** (a) `shell: true` for npm only · (b) run `node <npm-cli.js>` directly · (c) add a dependency
such as `cross-spawn`.
**AI recommendation / implemented:** (b). Executables are limited to `node | npm | npx`; npm/npx resolve to
`process.execPath` + npm's own JS entry point. Commands are allowlisted by id in server config; the LLM can
only *name* an id, never pass arguments.
- Child env is scrubbed: names matching key/token/secret/password/credential/auth/cookie/session and all
  `npm_*` variables are removed, `CI=1` is set.
- Timeout kills the whole process tree (`taskkill /T /F` on Windows, process group on POSIX).
- stdout/stderr are capped per stream (default 200 kB).

**Consequences:** No shell anywhere. Target repos needing other tools (pnpm, yarn, make) are unsupported for now.
The env scrub is name-based; a secret in a variable with an innocent name would still be passed on.
