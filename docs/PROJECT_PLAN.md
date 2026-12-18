# Project Plan — AI Codebase Navigator & Feature Builder

Status: **APPROVED** (2026-12-16, user accepted D-001…D-005 in DECISION_LOG.md)
Deadline: Fri 2026-12-18 15:00 IST. Plan created: Wed 2026-12-16 ~22:30 IST (~40 working hours left).

## 1. Scope

### In scope (MVP)
A developer pastes a ticket and selects a local target repo. The system:
1. Analyses the requirement (goals, acceptance criteria, ambiguities).
2. Explores the repo with **read-only** tools (list, read, search) inside a guarded workspace.
3. Produces a structured plan: relevant files, existing patterns, proposed changes per file,
   assumptions, open questions, risks, test strategy.
4. Validates the plan deterministically (files exist / inside workspace / not denied / size limits).
5. Waits for **human approval** (approve / reject with feedback → re-plan).
6. Implements: LLM proposes edits as structured data; server applies them only to approved files,
   on a new git branch in the target repo.
7. Runs allowlisted verification commands (tests, typecheck) and captures real output.
8. Independent review: a fresh LLM call sees ticket + diff + test output (not the implementer's reasoning).
9. Final report: what changed, why, test results, review findings, unresolved items.
10. Full audit trail of LLM calls and tool executions per run.

### Out of scope (deferred)
- Live Jira integration (MCP or REST) — paste ticket text instead. *Stretch: Jira MCP.*
- Multi-repo, remote repos, cloning from URLs.
- Container sandboxing of test execution (documented as a known risk).
- Embeddings / vector search (grep + file tree is enough for demo-size repos).
- Auth, multi-user, deployment.
- Gemini second model (only if a concrete reason appears, e.g. cross-model review experiment).
- Auto-fix loop after failed tests (stretch: one bounded retry).

## 2. Architecture (proposed)

```
web (React/Vite)  ──REST──▶  server (Express)
                                 │
                                 ├─ api/            routes: POST /runs, GET /runs/:id, POST /runs/:id/approve|reject
                                 ├─ workflow/       stateMachine.ts (deterministic), orchestrator.ts (runs stages)
                                 ├─ stages/         analyze+explore, validatePlan, implement, verify, review, report
                                 ├─ llm/            LLMClient interface, AnthropicClient, FakeLLMClient
                                 ├─ tools/          workspaceGuard, fsTools (read-only), editApplier, commandRunner, git
                                 ├─ security/       untrusted-content wrapping, secret redaction
                                 └─ store/          JSON run store + audit.jsonl
```

### Workflow state machine (deterministic)
```
CREATED → EXPLORING → PLAN_READY → AWAITING_APPROVAL ─┬─ approve → IMPLEMENTING → VERIFYING → REVIEWING → COMPLETED
                                                      └─ reject(feedback) → EXPLORING (bounded re-plans)
REVIEWING → AWAITING_DECISION (failed tests or review problems, D-011) ─┬─ accept as is → COMPLETED
                                                                       └─ request repair (once) → IMPLEMENTING
any stage error → FAILED          (illegal transitions throw; every transition audited)
```

### Responsibility split
| Deterministic code | LLM |
|---|---|
| State transitions, approval gate | Requirement analysis |
| Workspace path guard, deny-list | Choosing what to explore |
| Write scope = approved file list | Plan, assumptions, questions |
| Command allowlist, timeouts | Code edits (as data) |
| Schema validation of all LLM output | Independent review |
| Audit log, git branch handling | Final explanation |

### Prompt-injection defences
- Untrusted content wrapped as `<untrusted_data source="...">…</untrusted_data>`; system prompt says
  instructions within are data.
- Exploration tools cannot write or execute; even a fully hijacked explorer can only read inside the workspace.
- Implementation can only touch human-approved files; commands come from config, never from the LLM.
- Secret redaction before content leaves the machine; denied files never read.
- Test fixture: a repo file containing "ignore previous instructions…" to demonstrate the defence.

## 3. Development phases & milestones

| # | Milestone | Target | Acceptance criteria |
|---|---|---|---|
| M0 | Foundation: docs, git, workspace scaffold, tooling verified | Wed 16 night | Docs exist; `npm install`, `npm test`, `tsc` run green on empty scaffold |
| M1 | Deterministic core: WorkspaceGuard, read-only fs tools, state machine, run store + audit log, command runner | Thu 17 AM | Unit tests incl. traversal/symlink/deny-list/illegal-transition cases pass |
| M2 | LLM layer + Explore/Plan stage (Fake + Anthropic clients), plan validator | Thu 17 midday | Fake-client test produces validated plan; one real run against sample repo recorded |
| M3 | Approval → Implement → Verify → Review → Report | Thu 17 evening | End-to-end run on sample repo via REST/CLI, real test output captured |
| M4 | React UI (ticket form, plan view, approve/reject, diff + test + review view) | Fri 18 AM | Demo flow works in browser |
| M5 | Demo + submission: sample ticket(s), injection demo, README, AI journal polish, recording | Fri 18 by 13:00 | Submission ready with 2h buffer |

Cut order if late: M4 UI shrinks to a single page → re-plan loop dropped → review stage merged into report.
The approval gate, workspace guard and real test execution are **never** cut.

## 4. Demo target

`examples/sample-repo/`: a small TypeScript Express + Vitest API (e.g. a task/invoice service) with
existing patterns to discover, plus 2–3 sample tickets in `examples/tickets/`, one containing an
injection attempt.

## 5. Deferred features / stretch
Jira MCP input · one bounded auto-fix retry after failed tests · cross-model review (Gemini) experiment ·
cost/token dashboard per run · Claude Code skill/hook packaging of the workflow.
