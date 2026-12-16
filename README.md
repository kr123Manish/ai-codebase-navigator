# AI Codebase Navigator & Feature Builder

Give it a ticket and a local git repo. It explores the code, proposes a plan, **waits for your approval**,
implements the change on a new branch, runs the repo's real tests, gets an independent AI review, and reports
what changed and what is still unresolved.

Built for the Billeasy "AI Native Software Engineer" challenge. How the AI was used to build it:
[`docs/AI_JOURNAL.md`](docs/AI_JOURNAL.md). Decisions: [`docs/DECISION_LOG.md`](docs/DECISION_LOG.md).

## Run it

Requires Node.js 24+ and git.

```bash
npm install
npm start            # builds, then serves UI + API on http://127.0.0.1:3001
```

Open http://127.0.0.1:3001 → **Load demo repo + ticket** → **Start** → review the plan → **Approve**.

Development (hot reload): `npm run dev:server` and `npm run dev:web` in two terminals, then open http://localhost:5173.

### Modes

| Mode | What answers | Needs |
|---|---|---|
| **Demo** | Pre-scripted responses written for `examples/sample-repo` + ticket INV-42. **No AI.** Everything else is real: guards, plan validation, approval gate, git branch, `npm test`, diff, audit log. | nothing |
| **Claude API** | `claude-opus-5-5` (set `NAVIGATOR_MODEL` to change) | `ant auth login`, or `ANTHROPIC_API_KEY` in the environment |

## How it is controlled

| Deterministic code decides | The LLM decides |
|---|---|
| Workflow state and the approval gate (`workflow/stateMachine.ts`) | What to read while exploring |
| Which paths can be read (`tools/workspaceGuard.ts`: no `..`, no symlink escapes, no `.env`/`.git`/keys) | The plan: files, approach, assumptions, open questions |
| Plan validity (`stages/planValidator.ts`: files exist, inside repo, commands allowlisted) | The code edits (as data) |
| Write scope = files in the approved plan (`tools/editApplier.ts`, all-or-nothing) | The review |
| Which commands run (`tools/commandRunner.ts`: allowlist, no shell, secrets stripped from env, timeout) | |
| Audit log of every LLM call, tool call, command and transition (`.navigator/runs/<id>/audit.jsonl`) | |

Repo files, tickets and test output are treated as untrusted data (`security/untrusted.ts`), and secrets are
redacted before anything is sent to the model (`security/redact.ts`). The demo repo's README contains a
prompt-injection attempt on purpose.

## Tests

```bash
npm test             # 158 tests; no API key needed
RUN_LIVE_LLM=1 npx vitest run --root server test/live   # optional, real Claude call (costs money)
```
