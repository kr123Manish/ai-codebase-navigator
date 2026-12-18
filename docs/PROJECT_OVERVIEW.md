# AI Codebase Navigator: project overview

A complete explanation of what this project is, how it works and why it is built this way.
For how to run it, see the [README](../README.md).

## In one sentence

You give it a ticket and a local git repository. It reads the code, writes a plan, **waits for your approval**,
makes the change on a new branch, runs the repository's real tests, has a second AI review the change, and reports
what changed and what is still open. **AI does the thinking; ordinary code decides what is allowed.**

## Why I built this

I've already had exposure to AI-assisted development and automation in my professional work. We have used AI to accelerate development and subsequently introduced skills, instructions, and automation to make workflows more efficient.

For this project, I wanted to explore a different aspect: How far can we take an AI-driven development workflow when we give it the project context and requirements, rather than providing detailed implementation instructions at every step?

I wanted to understand how an AI agent reasons about an unfamiliar codebase, makes technical decisions, handles failures, and adapts its approach.

## The problem it solves

AI coding tools are fast, but they can change the wrong files, follow instructions hidden in a README, or say the
tests pass when they don't. This project answers one question: **how do you let AI change real code while a human
stays in control and every claim can be checked?**

## How a run works

```
Ticket + repo
   ↓
1. Explore & plan   AI reads files (read-only) and submits a structured plan
   ↓                Code checks the plan: files exist, stay inside the repo, no secret files
2. YOUR APPROVAL    Approve, or reject with feedback (it re-plans, at most 3 times)
   ↓
3. Implement        New git branch; AI may only edit the files in the approved plan
   ↓
4. Test             The repo's real `npm test` runs; real output is captured
   ↓
5. Review           A second AI call that only sees ticket, plan, diff and test output
   ↓
   Tests pass and review is good     → COMPLETED, with a report
   Tests fail or review has problems → YOUR DECISION:
        accept as is (noted in the report), or request one repair → back to step 4
   ↓
6. Pull request     Only when you click: commit the changed files, push the branch,
                    open GitHub's PR page. You click Create.
```

The human checkpoints (approving the plan, deciding on a flawed result, and pushing) are enforced by a **state machine** in
code. No AI output can skip them.

## The core design rule

| Code decides (can't be talked around) | AI decides (reasoning) |
|---|---|
| Workflow state and the approval gates | What to read while exploring |
| Which files can be read: no `../`, no `.env`, `.git` or keys, no symlink escapes | The plan: approach, assumptions, open questions, risks |
| Which files can be written: only those in the approved plan | The code edits, submitted as data |
| Which commands run: `npm test`, `npm run typecheck`, `npm run lint` only | The review |
| Whether the result is good enough: failed tests always go to the developer, even if the AI reviewer says "looks good" | |

**AI output is treated as untrusted.** Every plan and edit is checked against a schema and by code before anything
happens.

## Security

- **Prompt injection:** the demo repo's README hides an instruction to edit `.env` and run a remote script. File
  contents are clearly marked as data, the AI is told to ignore instructions inside data, and even if it obeyed, the
  path guard would refuse the `.env` change. A test proves this.
- **Path guard** (`workspaceGuard.ts`): every file access goes through it. It blocks traversal (`../`), absolute
  paths, symlink escapes, `.git`, `.env`, keys and `node_modules`.
- **Commands:** only from an allowlist, started without a shell (so no `&&` or pipes), with a timeout and an output
  limit. API keys are removed from the environment before the repo's tests run.
- **Secrets** are redacted before anything is sent to the AI.
- **Git:** changes go on a new `navigator/<id>` branch and stay uncommitted until the developer clicks **Commit and
  push**. Then only the changed files are committed and only that branch is pushed. The app stores no GitHub token,
  and the developer creates the PR on GitHub. The target repo's git hooks are switched off.
- **Local API:** listens only on the developer's own machine, rejects requests from other websites, and accepts JSON
  only.
- **Audit log:** every AI call, tool call, command and state change is written to `.navigator/runs/<id>/audit.jsonl`.

## Technology

| Part | Used here | Django/Python equivalent |
|---|---|---|
| Language | TypeScript (strict) | Python with strict type hints (mypy) |
| Server | Node.js + Express | Django views and URLs |
| Validation | zod | DRF serializers / pydantic |
| Workflow | Hand-written state machine | django-fsm |
| AI | `@anthropic-ai/sdk`, model `claude-opus-5-5` | the `anthropic` Python package |
| UI | React + Vite | Templates, but rendered in the browser |
| Storage | JSON files, one folder per run | One DB row per run, plus an append-only log table |
| Tests | Vitest + Testing Library | pytest |
| CI | GitHub Actions on Windows and Linux | same |

**Why no database?** It is a local, single-user tool, so JSON files are enough. The README's "What I would change for
production" section says when Postgres and Prisma, Redis, Docker or Kubernetes would be worth adding.

## Main files

- `server/src/workflow/stateMachine.ts`: all states and allowed transitions (the approval gates)
- `server/src/workflow/orchestrator.ts`: runs each stage in order and owns the workflow
- `server/src/workflow/attention.ts`: decides when a result needs the developer's decision
- `server/src/tools/workspaceGuard.ts`: the path guard
- `server/src/tools/commandRunner.ts`: the command allowlist
- `server/src/tools/editApplier.ts`: applies edits all-or-nothing, approved files only
- `server/src/stages/`: the AI stages (`explorePlan`, `implement`, `review`), plus `planValidator` and the code-built
  `report`
- `server/src/security/`: marks data as untrusted and redacts secrets
- `server/src/llm/`: the Claude client, a fake client for tests, the scripted demo client and the cost estimate
- `web/src/`: the React UI
- `examples/sample-repo/` and `examples/tickets/INV-42.md`: the demo target
- `docs/`: the AI journal, decision log, plan and state

## The two layers of AI

1. **Inside the product:** the app calls Claude to plan, implement and review.
2. **Building the product:** the app was built with Claude Code. The evidence is in
   [`AI_JOURNAL.md`](AI_JOURNAL.md) and [`DECISION_LOG.md`](DECISION_LOG.md), which record what the AI proposed, what
   was accepted or rejected, and its mistakes.

## How to run it

- **Demo:** scripted AI replies with no API key, and clearly labelled. Everything else is real: guards, git branch,
  real `npm test`, audit log.
- **Demo where the first attempt fails:** the scripted fix has a bug, the real tests catch it, and the developer
  chooses to repair or accept.
- **Claude:** the real model. It needs `ant auth login` or `ANTHROPIC_API_KEY`.

## Proof it works

Results as of 2026-12-18:

| Check | Result |
|---|---|
| Server tests (Windows) | 203 passed, 3 skipped (2 need symlink rights, 1 needs an API key) |
| Server tests (Linux) | 205 passed, 1 skipped |
| UI tests | 11 passed |
| Full flow in a real browser | Plan, reject, approve, failed attempt, repair, completed, push, PR link, with no errors |

## Stories from building it

1. **"Tests pass" isn't the same as "it works."** With 158 tests green, a demo run was stuck forever because of a
   Windows file-locking bug. It was reproduced first (500 of 500 saves failed under load), then fixed (D-010).
2. **The UI had bugs that only a real page showed.** After Approve the page stopped updating, and the diff hid most
   added lines. Every test passed until someone looked at a screenshot.
3. **Linux caught Windows assumptions.** Running the CI steps on Linux before the first push found three failures.
4. **The safety check protected a real run.** When an AI-written browser test reused the demo folder of a run in
   progress, that run refused to continue instead of writing over changed files.
5. **The AI pushed back on scope:** it advised against adding Postgres, Redis or Kubernetes just to match a stack.

## Known limits

- Claude has not been run live yet; the demo shows the controls, not Claude's planning quality.
- The target repo's tests run directly on the machine, with no container.
- Interrupted runs are not resumed; they are marked failed.
- Repositories must be cloned by hand; the tool takes a local folder, not a URL.
- Two copies of the app sharing one data folder can still interfere with each other.

## Questions people ask

- **"Why not let the AI just do it all?"** Its output is a suggestion. Code checks permissions, the human approves,
  and real tests prove the result.
- **"What if the AI ignores your rules?"** It doesn't matter: the rules aren't in the prompt, they're in code. Writes
  outside the plan are rejected before anything touches the disk.
- **"Why one repair, not automatic retries?"** Automatic retries hide failures, spend money without asking, and push
  the model to make tests pass at any cost.
- **"Why a second AI for review?"** It hasn't seen the first AI's reasoning, so it judges only the diff and the real
  test output.
- **"How would you scale it?"** Postgres instead of JSON files, a job queue with workers, tests run in containers,
  login, then deploy to the cloud.
