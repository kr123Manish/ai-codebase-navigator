# AI Codebase Navigator & Feature Builder

Give it a ticket and a local git repo. It explores the code, proposes a plan, **waits for your approval**,
implements the change on a new branch, runs the repo's real tests, gets an independent AI review, and reports
what changed and what is still unresolved.

Built for an open-ended AI challenge. How the AI was used to build it:
[`docs/AI_JOURNAL.md`](docs/AI_JOURNAL.md). Decisions: [`docs/DECISION_LOG.md`](docs/DECISION_LOG.md).
Full explanation of the project: [`docs/PROJECT_OVERVIEW.md`](docs/PROJECT_OVERVIEW.md).

## Run it

Requires Node.js 24+ and git.

```bash
npm install
npm start            # builds, then serves UI + API on http://127.0.0.1:3001
```

Open http://127.0.0.1:3001 → **Load demo repo + ticket** → **Start** → review the plan → **Approve**.

To work on your own project, clone it first and enter its **local folder** (for example `C:\repos\my-api`), not its
GitHub link. When a run is finished, **Commit and push** commits the changed files, pushes the branch to `origin` with
your own git login, and opens GitHub's pull request page with the title and description filled in. You click Create.

Pick **"Demo where the first attempt fails its tests"** to see what happens when the AI gets it wrong.

Development (hot reload): `npm run dev:server` and `npm run dev:web` in two terminals, then open http://localhost:5173.

### Modes

| Mode | What answers | Needs |
|---|---|---|
| **Demo** | Pre-scripted responses written for `examples/sample-repo` + ticket INV-42. **No AI.** Everything else is real: guards, plan validation, approval gate, git branch, `npm test`, diff, audit log. | nothing |
| **Demo, first attempt fails** | The same, but the scripted first attempt has a bug that the repo's real tests catch. You decide: request a repair or accept it as is. | nothing |
| **Claude API** | `claude-opus-5-5` (set `NAVIGATOR_MODEL` to change) | `ant auth login`, or `ANTHROPIC_API_KEY` in the environment |

## How it is controlled

| Deterministic code decides | The LLM decides |
|---|---|
| Workflow state and the approval gate (`workflow/stateMachine.ts`) | What to read while exploring |
| Which paths can be read (`tools/workspaceGuard.ts`: no `..`, no symlink escapes, no `.env`/`.git`/keys) | The plan: files, approach, assumptions, open questions |
| Plan validity (`stages/planValidator.ts`: files exist, inside repo, commands allowlisted) | The code edits (as data) |
| Pushing: only when you click, only the changed files, never to the base branch; you create the PR yourself (`workflow/orchestrator.ts` `publish`) | |
| Write scope = files in the approved plan (`tools/editApplier.ts`, all-or-nothing) | The review |
| Whether a change is good enough to finish (`workflow/attention.ts`: failed tests always go to you, whatever the AI reviewer says) | |
| Which commands run (`tools/commandRunner.ts`: allowlist, no shell, secrets stripped from env, timeout) | |
| Audit log of every LLM call, tool call, command and transition (`.navigator/runs/<id>/audit.jsonl`) | |

Repo files, tickets and test output are treated as untrusted data (`security/untrusted.ts`), and secrets are
redacted before anything is sent to the model (`security/redact.ts`). The demo repo's README contains a
prompt-injection attempt on purpose.

## Tests

```bash
npm test             # server and UI tests; no API key needed
RUN_LIVE_LLM=1 npx vitest run --root server test/live   # optional, real Claude call (costs money)
```

CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on Windows and Linux for every push to `main` or `develop`.

## What I would change for production

This is a local tool for one developer, so it uses JSON files and one process. I would add these only when needed:

| When | Change |
|---|---|
| Several users, or run history to search | PostgreSQL with Prisma instead of JSON files, plus login and per-user permissions |
| Runs must survive a restart, or run in parallel | A job queue (e.g. Redis) with separate workers. Today an interrupted run is marked `FAILED` |
| Repositories I don't fully trust | Run their tests in a container without network access. Today they run directly on your machine |
| Hosted for a team | Docker images on AWS; Kubernetes only once there are enough workers to need scheduling |
