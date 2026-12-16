# Project State

_Last updated: 2026-12-16 ~23:35 IST (Session 2)_

## Current phase
**M0 — Foundation: DONE.** **M1 — Deterministic core: DONE.** Next: M2 (LLM layer + Explore/Plan).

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
- API key for live LLM runs (needed by M2).
