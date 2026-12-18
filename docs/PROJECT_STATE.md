# Project State

_Last updated: 2026-12-17 ~23:30 IST (Session 3)_

## Current phase
**M0–M4 DONE and working end to end in demo mode.** Live Claude run still BLOCKED (no credentials).
Next: M5 (commit, live run, write-up, recording).

## How to see it
`npm start` → http://127.0.0.1:3001 → "Load demo repo + ticket" → Start → Approve.

## Completed
- [x] Environment inspected (see below)
- [x] CLAUDE.md, PROJECT_PLAN.md, PROJECT_STATE.md, DECISION_LOG.md, AI_JOURNAL.md, NEXT_SESSION.md created
- [x] Git: remote `origin` = github.com/kr123Manish/ai-codebase-navigator; first commit `acd3fb8` (docs only)
      pushed to `develop` and `main`. Work continues on `develop`.
- [x] D-001…D-005 accepted by the user (2026-12-16)
- [x] M0 scaffold: npm workspaces (`server/`, `web/`), shared `tsconfig.base.json` (strict), Express app with
      `GET /api/health`, Vite + React placeholder page with `/api` proxy to :3001
- [x] M1: `server/src/tools/workspaceGuard.ts` + 37 tests (traversal, absolute/UNC/drive paths, NUL, deny-list,
      junction and symlink escapes). Committed and pushed as `d525325`.
- [x] M1: `server/src/tools/fsTools.ts`: read-only listFiles / readFile / searchText (literal only), caps,
      binary detection, denied paths and symlinks invisible (12 tests)
- [x] M1: `server/src/workflow/stateMachine.ts`: pure transitions, approval gate, bounded re-plans (24 tests)
- [x] M1: `server/src/store/runStore.ts`: JSON run files + `audit.jsonl`, zod-validated on load, UUID-checked ids,
      atomic writes, per-run lock (17 tests)
- [x] M1: `server/src/tools/commandRunner.ts`: allowlist by id, no shell, npm via `node npm-cli.js`, env scrub,
      tree-kill timeout, output caps (10 tests). See D-006.
- [x] M1 committed and pushed to `develop` (commit "feat: complete M1 deterministic core")
- [x] M2: `@anthropic-ai/sdk` 1.22.0 installed. `llm/`: `LLMClient` interface (SDK beta types), `AnthropicLLMClient`
      (streaming, refusal fallback, lazy client), `FakeLLMClient` (scripted, records requests)
- [x] M2: `security/untrusted.ts` (wrapping that content cannot escape), `security/redact.ts` (token formats,
      quoted/env assignments, URL passwords; leaves ordinary code alone)
- [x] M2: `stages/planSchema.ts` (zod; tool JSON schema generated from it), `stages/planValidator.ts`
      (exists / not exists / guard / deny-list / duplicates / command allowlist / change limit)
- [x] M2: `stages/explorePlan.ts`: bounded manual tool loop, read-only tools, submit_plan with validation feedback,
      nudges, refusal/truncation handling, per-call and per-tool audit
- [ ] M2: one real run against the sample repo (needs credentials; test is written: `test/live/explorePlan.live.test.ts`)
- [x] M3: `tools/editApplier.ts` (all-or-nothing, approved-scope, exact single match, CRLF-tolerant), `tools/git.ts`
      (hooks disabled), `stages/{toolLoop,implement,verify,review,report}.ts`, `workflow/orchestrator.ts`,
      `api/routes.ts` (Origin guard, JSON-only, error mapping), `config.ts`, `demo/demoRepo.ts`, `llm/demoLLMClient.ts`
- [x] M4: React UI: new-run form with demo loader, run list, stepper, plan view, approve/reject, diff, test output,
      review, report, audit log (`web/src/{App,RunView,StateBadge,api}.tsx|ts`, `styles.css`)
- [x] `examples/sample-repo` (invoice service, node:test, planted README injection) + `examples/tickets/INV-42.md`
- [x] README with run instructions; `npm start` builds and serves UI + API on :3001
- [x] M2–M4 committed and pushed to `develop` (commit "feat: M2-M4 …")

- [x] Run store `EPERM` bug fixed (`store/renameWithRetry.ts`, locked reads) and interrupted runs marked `FAILED` at
      startup (D-010).

- [x] Repair round and human decision after failed tests or review problems (D-011), with a scripted failing demo
- [x] UI: polling continues after decisions and reconnects; diff shows every line; time and estimated cost per stage
- [x] UI tests, CI workflow for Windows and Linux, README section on production changes (D-012).

- [x] Commit and push for a pull request, after a click; PR created on GitHub's page (D-013)

## Environment (verified 2026-12-16)
| Item | Value |
|---|---|
| OS | Windows 11 |
| Node / npm | v24.19.0 / 11.17.0 |
| Git | 2.43.0.windows.1 |
| Claude Code | 2.1.348 |
| GitHub CLI (`gh`) | **not installed** (pushing works through Git Credential Manager) |
| ANTHROPIC_API_KEY | **not set** |
| Project path | `C:\Users\Dell -G15\Desktop\ai-codebase-navigator` (contains a space, no `&`) |

Installed versions (from `npm install`, 2026-12-16): typescript 7.0.2, vitest 5.1.2, @types/node 26.6.12,
express 5.3.0, zod 4.6.7, tsx 4.23.16, @types/express 5.0.6, react / react-dom 19.3.1, vite 8.4.4,
@vitejs/plugin-react 6.3.1.

## Tests executed (this session, real results)
| Command | Result |
|---|---|
| `npm test` (after M0 scaffold) | server 1/1 passed; web: no test files (passWithNoTests) |
| `npm run typecheck` | server + web clean |
| `npm run build` | server tsc build OK; web vite build OK (219 kB JS) |
| tsx dev server smoke test | `GET /api/health` → `{"status":"ok"}` |
| `vitest run` server (after WorkspaceGuard), 1st run | **FAILED**: test-file bug (`it.each` read `outside` before `beforeEach` set it). Fixed. |
| `vitest run` server, 2nd run | **35 passed, 2 skipped** (file-symlink tests skip: EPERM without Windows Developer Mode) |
| fsTools / stateMachine / runStore / commandRunner, each run separately | 12 / 24 / 17 / 10 passed, first try |
| `npm test` (full, end of M1) | **6 files, 98 passed, 2 skipped** |
| `npm run typecheck`, `npm run build` (end of M1) | clean / OK |
| `tsc --noEmit` server, first M2 typecheck | **3 errors** in planValidator (union narrowing by truthiness); fixed with an `ok` discriminant |
| M2 tests, first run | **2 failed / 37 passed**: both were wrong test expectations (sanitiser also replaces `=`; a more specific redaction rule fired first). Assertions corrected, code unchanged. |
| `npm test` (full, end of M2) | **11 files passed, 1 skipped; 137 passed, 3 skipped** (2 symlink + 1 live LLM) |
| `npm run typecheck`, `npm run build` (end of M2) | clean / OK |
| Live LLM test | **not run**: no `ANTHROPIC_API_KEY`, `ant` CLI not installed |
| explore tests after `toolLoop` refactor | 23/23 passed |
| M3 new tests (editApplier, orchestrator e2e with real git + real `npm test`, API) | **21/21 passed, first run** |
| `npm test` (full, end of M4) | **14 files passed, 1 skipped; 158 passed, 3 skipped** |
| `npm run typecheck`, `npm run build` (end of M4) | clean / OK (web 232 kB JS) |
| Live server smoke run (`node server/dist/index.js`, demo run via HTTP) | UI served; run COMPLETED; target `npm test` exit 0; review looks_good |
| Session 3: new store tests on the old code | **2 failed** with `EPERM rename` (bug reproduced) |
| Session 3: `npm test` (full, after the fix) | **15 files passed, 1 skipped; 166 passed, 3 skipped** |
| Session 3: `npm run typecheck`, `npm run build` | first typecheck **1 error** (`Promise.withResolvers`), fixed; then clean / OK |
| Session 3: store stress test, 500 saves | before: 500 failed with readers, 25 without; after: **0 and 0** |
| Session 3: live server, 5 demo runs polled nonstop | 5/5 COMPLETED, target `npm test` exit 0 |
| Session 3, part 2: new UI polling tests on the old code | **2 failed** (both bugs reproduced) |
| Session 3, part 2: Linux (Ubuntu in WSL, Node 24.19.0), 1st run | **3 failed**; path guard and one test fixed |
| Session 3, part 2: scripted click-through in headless Edge | reject, approve, failed attempt, repair, completed; 69 of 69 diff lines visible; no console errors |
| Session 3, part 2: final run on Windows | server **184 passed, 3 skipped**; web **9 passed**; typecheck and build OK |
| Session 3, part 2: final run on Linux | server **186 passed, 1 skipped**; web **9 passed**; typecheck and build OK |
| Session 4: final run on Windows | server **203 passed, 3 skipped**; web **11 passed**; typecheck and build OK |
| Session 4: final run on Linux | server **205 passed, 1 skipped**; web **11 passed**; typecheck and build OK |
| Session 4: browser run to the PR step (local stand-in remote) | pushed; PR link shown; no console errors |
| GitHub Actions CI | green on Windows and Linux for `165f4c8` |

## Known issues / risks
1. ~~Path contains `&`~~ — resolved: folder is now `ai-codebase-navigator`. The remaining space in the user
   folder (`Dell -G15`) is verified harmless: install, test, build and dev all work.
2. **No Anthropic API key**: live runs are blocked until one is provided (needed by M2). FakeLLMClient work is unaffected.
3. **Running target-repo tests executes that repo's code** on this machine; mitigated by the command allowlist and
   a user-selected repo only; no container sandbox (deferred).
4. **npm held back esbuild's postinstall script** (npm `allow-scripts` policy). esbuild works anyway (vite build
   and tsx verified). Left unapproved on purpose; run `npm approve-scripts esbuild` only if something breaks.
5. File-symlink escape tests are skipped on this machine (no Developer Mode). Directory-junction escapes are
   tested and pass; the guard code path for file symlinks is the same `realpath` check.
6. Tight deadline (~40h). Cut order defined in PROJECT_PLAN §3.

## Blockers
- Credentials for live LLM runs: `ant auth login` (needs `ant` CLI) or `ANTHROPIC_API_KEY`. Blocks M2's live run
  and every end-to-end demo; all Fake-client work proceeds without it.
