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

---

## D-007 — LLM layer details (M2)
**Status:** ACCEPTED by AI as implementation detail (2026-12-16); **needs user confirmation on the fallback point**.

**Decisions (each checked against the Claude API docs bundled with Claude Code, SDK `@anthropic-ai/sdk` 1.22.0):**
1. **Beta Messages API + server-side refusal fallback** (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`).
   If a safety classifier declines a request (plausible false positive on security-related code), the API reruns
   it on a fallback model in the same call. The SDK guidance makes this the default for `claude-opus-5-5`.
   Cost: the rescue bills at the fallback model's rates. It can be turned off with `refusalFallback: false`.
2. **Streaming + `finalMessage()`** for every call, to avoid HTTP timeouts on long thinking turns.
3. **Adaptive thinking (always on for Opus 5.5) + explicit `effort: "high"`** for planning. Opus 5.5's default is
   `medium`; planning quality matters more than cost here. Configurable per stage.
4. **Plan delivered through a `submit_plan` tool**, validated by zod, then by `planValidator`. Validation errors
   go back to the model as a tool error (up to 3 attempts) instead of a full re-plan. Not `strict: true`: we
   validate ourselves either way, and avoid schema-subset limits.
5. **Manual tool loop**, not the SDK's beta Tool Runner: we need per-call audit, bounded turns/nudges, and our
   own error classification (model-caused errors go back to the model, others fail the run).
6. A refusal (`stop_reason: "refusal"`) or truncation (`max_tokens`) throws a typed error; that turn's tool calls
   are never executed.

---

## D-008 — Demo mode with a scripted LLM stand-in
**Status:** ACCEPTED by AI (2026-12-16) after the user asked to "complete it in auto pilot mode so I can see something".

**Problem:** No API credentials on this machine, but the user wants to see the product working.
**Decision:** `DemoLLMClient` returns pre-scripted responses for `examples/sample-repo` + ticket INV-42. It is
**labelled everywhere** (UI, run record, report, model name `demo-scripted (no AI)`), so it can't be mistaken for real AI
output. All deterministic parts run for real on a fresh git repo, including the target's real `npm test`.
**Consequences:** The demo proves the control flow, guards and UI; it does not prove the quality of Claude's
planning or code. That still needs one live run (`mode: "claude"`).

---

## D-009 — M3 safety details (implementation, git, API)
**Status:** ACCEPTED by AI as implementation detail (2026-12-16); open to user review.
- Changes are left **uncommitted** on branch `navigator/<run-id>`. Committing would run the target repo's git hooks,
  and the developer should review before committing.
- Every git call runs with `core.hooksPath` pointed at an empty folder and `core.fsmonitor=false`. Otherwise
  `git switch` could run a repo-configured program.
- The workspace must be a git repo with no uncommitted changes, checked at run creation and again before writing.
- Edits are all-or-nothing: every edit is validated (approved path, guard, exact single match) before any file is written.
- The API listens on 127.0.0.1 only, rejects requests whose `Origin` is not the app itself, and accepts only JSON
  POST bodies. This blocks a malicious website from driving the local API (CSRF); there is no login.
- Default verification commands are the target repo's own `npm test` / `npm run typecheck` / `npm run lint`.
  Never `npx <pkg>`, which could download and run new code.

---

## D-010 — Run store saves on Windows, and recovery after a restart
**Status:** ACCEPTED by user (2026-12-17).

**Problem:** Windows refuses to rename over a file that is open (`EPERM`). The UI polls `run.json`, so a save could
fail; recording that failure could fail the same way, leaving a run in `EXPLORING` forever (seen in run `9599c86b`).
**Decision:**
- Reads of `run.json` take the same per-run lock as writes, so the app never blocks itself.
- The rename is retried for about 2 seconds on `EPERM`/`EACCES`/`EBUSY`, because other programs can hold the file too.
- At startup, before any request is served, runs that were mid-stage are marked `FAILED` with an explanation.
  Runs awaiting approval are kept. Recovery starts only once the port is ours, so starting a second server by
  accident cannot fail the first one's runs. A second server on **another** port shares the data folder and still can.

**Consequences:** If another program holds the file for longer than that, the save still fails. Interrupted runs are
not resumed; the user starts a new one.

---

## D-011 — A human decides when the result has problems; one repair round
**Status:** ACCEPTED by user (2026-12-17).

**Problem:** A run with failing tests or a "needs changes" review still ended as `COMPLETED`, and the developer could
not respond.
**Decision:**
- New state `AWAITING_DECISION`. Code decides when it applies (`workflow/attention.ts`): failed, timed-out or missing
  tests always count, even if the AI reviewer says "looks good".
- The developer either accepts the change as is (recorded in the report) or requests **one** repair with an optional
  instruction. The repair keeps the approved write scope, then the same tests and a fresh review run again.
- The repair is refused if the branch or the changed files were edited since the review, so it never overwrites the
  developer's work. The failed attempt stays visible in the UI and the report.

**Alternative rejected:** an automatic retry loop. It hides failures, costs tokens without asking, and pushes a model
towards making tests pass at any price.

---

## D-012 — UI tests, CI and estimated cost
**Status:** ACCEPTED by user (2026-12-17).
- UI tests use Testing Library and jsdom. jsdom has no layout, so visual bugs still need a real browser.
- GitHub Actions runs typecheck, tests and build on Windows and Linux. No API key is used.
- `\\` in requested paths is treated as a separator on every system, so the path guard behaves the same everywhere.
- Cost per stage is estimated from list prices in `llm/usageSummary.ts`. Unknown models show "unknown", never $0.

---

## D-013 — Pull requests: the developer clicks, GitHub creates
**Status:** ACCEPTED by user (2026-12-18). The user chose to clone repositories themselves, so cloning from URLs stays
out of scope.

**Decision:** a finished run shows **Commit and push**. Only when clicked, code (not the AI) commits exactly the files
the run changed on the run's own branch, after checking they still match what was tested and reviewed. It pushes that
branch to `origin` with the developer's normal git login, and links to GitHub's "Open a pull request" page, filled from
the ticket and the recorded results. The developer clicks Create there.
- The app holds no GitHub token, and a person presses the last button: the third human checkpoint.
- Hooks stay off for commit and push (D-009). Commits use the developer's git identity.
- Other git hosts: the branch is pushed, and the developer opens the PR there.

**Alternative rejected for now:** creating the PR through the GitHub API, which needs a token stored in the app.
