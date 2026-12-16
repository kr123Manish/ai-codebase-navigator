# AI Journal

Actual record of AI collaboration. Only things that really happened. Newest session last.

---

## Session 1 — Wed 2026-12-16 (evening)

**Tool/model:** Claude Code 2.1.348, model Claude Opus 5.5.

**What I asked:** Act as architect/mentor; understand the assignment, propose an MVP architecture,
identify risks/over-engineering, create persistent project docs, inspect the local environment,
propose the first milestone. Explicitly: do not implement features yet.

**What the AI did (actually executed):**
- Inspected the project folder: empty, not a git repo.
- Checked toolchain: Node v24.19.0, npm 11.17.0, Git 2.43.0, Python 3.13.0, Claude Code 2.1.348; pnpm not installed.
- Checked for Anthropic credentials: no `ANTHROPIC_API_KEY`, no `ant` CLI / profile. → Product cannot make live
  Claude API calls until a key is provided (Claude Code itself works; it is separately authenticated).
- Loaded Claude Code's built-in `claude-api` skill to get current model IDs / SDK guidance instead of relying on memory.
- Wrote CLAUDE.md and docs/*.md with an architecture marked PROPOSED.

**Notable AI behaviour / where judgment was needed:**
- The `claude-api` skill's default guidance is "agents default to Managed Agents". The AI did not follow
  that default blindly: our requirements (local repo, deterministic gates, visible controls) fit the
  "workflow with code-controlled logic" tier better. Recorded as D-001 with alternatives, left for my decision.
- The AI flagged that the project path contains `&` and a space (`AI Codebase Navigator & Feature Builder`),
  which can break Windows `cmd`-based npm scripts. **Not yet verified** — to be tested during scaffold.

**Accepted / rejected:** pending my review of D-001…D-005.

**What I learned:** _to fill in_

---

## Session 2 — Wed 2026-12-16 (late evening)

**Tool/model:** Claude Code, model Claude Opus 5.5.

**What I asked:** connect the repo with GitHub; commit to `develop`; push; create `main`; then
"start making with these proposal" (this approved D-001…D-005).

**What the AI did (actually executed):**
- Found the `origin` remote already configured and `gh` not installed. Checked access with `git ls-remote`.
- Checked `.gitignore` and grepped for secret-looking strings before the first commit. Committed docs to
  `develop`, pushed, then created and pushed `main` from the same commit.
- Interpreted my short "create branch and push" as `main` (the branch it had just mentioned) and said so
  in its reply, instead of asking.
- Recorded D-001…D-005 as ACCEPTED, scaffolded M0, installed the latest packages with `npm install`
  (versions were not pinned from memory), and verified with test, typecheck, build and a dev-server smoke test.
- Wrote `WorkspaceGuard` + tests (M1).

**Mistakes / surprises (real):**
- The AI's first WorkspaceGuard test file **failed to load**: `it.each([...path.join(outside, ...)])` is evaluated
  at collection time, before `beforeEach` sets `outside`. It read the error, moved the case into its own test, and reran.
- npm 11's `allow-scripts` policy blocked esbuild's postinstall. The AI did **not** auto-approve the script.
  It checked that vite and tsx still work and recorded it as a known issue.
- File-symlink tests can't run without Windows Developer Mode, so they are written to **skip visibly**
  (not pass silently). Directory junctions (no privilege needed) cover the escape case for real.

**Accepted / rejected:** all five architecture proposals accepted as recommended.
