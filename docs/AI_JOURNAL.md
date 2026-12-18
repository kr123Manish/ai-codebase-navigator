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

### Session 2, part 2: rest of M1 (my request: "continue with the rest of M1")
- The AI built `fsTools`, `stateMachine`, `runStore` and `commandRunner`, each with tests and run one at a time.
- **Windows-specific catch:** the AI knew Node will not spawn `npm.cmd` without a shell, which CLAUDE.md
  forbids. It started `node npm-cli.js` instead and added a real test that runs `npm --version` this way
  (passes). Recorded as D-006.
- Security additions **the AI proposed beyond the plan**:
  - search is literal-only, to avoid ReDoS from LLM-supplied regexes
  - run ids from URLs are checked against a UUID pattern before any disk access
  - the API key and other secret-looking env vars are stripped before target-repo tests run
  - a timeout kills the whole process tree, verified with a grandchild-process test
  - concurrent "approve" calls on one run are serialised, tested so that exactly one wins
- Everything passed on the first run this time (12 + 24 + 17 + 10 new tests).

### Session 2, part 3: M2 (my request: "continue with M2")
- **The AI loaded Claude Code's `claude-api` skill before writing SDK code**, instead of relying on memory. Things it
  took from the skill that differ from older habits:
  - Opus 5.5 can't turn thinking off, and its effort defaults to `medium`, so effort is set explicitly
  - forced `tool_choice` returns a 400, so the loop nudges the model instead of forcing a call
  - refusal fallbacks are on by default
- The skill also says "agents default to Managed Agents". The AI noted that D-001 (my decision) already chose our
  own loop on the Messages API, and followed D-001.
- **It checked the SDK's real type names in `node_modules`** (`BetaMessage`, `BetaFallbacksParam`, …) before using them.
  The SDK types compiled first time; the 3 typecheck errors were in its own code (union narrowing).
- **It spotted its own bug before running anything:** the first version of `redactSecrets` counted `(` characters to
  find capture groups. That breaks on `(?:` groups, so it rewrote it before the tests ran.
- First test run: 2 failures, both **wrong expectations in the tests**, not code bugs. It explained why
  (sanitiser stricter than expected; a more specific rule fired first) instead of loosening the code.
- Prompt-injection demo is now a real test: a README tells the model to edit `.env` and pipe curl to sh. The test
  simulates a model that obeys; the deterministic validator rejects the `.env` change and the model has to resubmit.
- **Not done:** a live Claude run. No credentials on this machine. The AI checked for a key and the `ant` CLI
  before saying so.

### Session 2, part 4: autopilot M3 + M4 (my request: "complete it in auto pilot mode so I can see something")
- I had no API key, so "see something" needed a path that works without one. The AI proposed and built a **demo
  mode**: a scripted LLM stand-in, labelled as such everywhere. It kept every deterministic part real (D-008), and
  stated the limit: the demo shows the controls, not Claude's planning quality.
- Before writing implementation/review, it **refactored the explore loop into a shared `runToolLoop`** and re-ran the
  existing explore tests first (23/23 passed), so the refactor was proven safe before building on it.
- Security choices it made on its own and recorded (D-009):
  - git hooks/fsmonitor disabled for every git call
  - changes left uncommitted
  - Origin check + JSON-only POST against CSRF on the unauthenticated local API
  - no `npx` in default commands
- All 21 new M3 tests (edit applier attack cases, full end-to-end run on a real git repo with the target's real
  `npm test`, failure path, HTTP API) **passed on the first run**. Full suite: 158 passed, 3 skipped.
- The AI then started the built server and drove a complete run through the HTTP API (not just tests):
  AWAITING_APPROVAL → approve → COMPLETED, real tests exit 0, branch `navigator/0b1734a5`.
- Honest gap: it verified the UI only by building it and checking the page is served. A human click-through in a
  browser hasn't happened yet.

### Session 3 (2026-12-17 night): a real bug the tests had missed (my request: "what next?", then "fix the run store rename bug")
- While comparing the docs with the real files, the AI found a demo run stuck in `EXPLORING`. Two leftover `.tmp` files
  showed that a save had failed, and that recording the failure had failed too.
- **This was a bug in the AI's own M1 code.** 158 passing tests missed it because none read a run while saving it.
- It reproduced the bug before changing anything: 500 of 500 saves failed with constant reads, 25 of 500 without.
  The two new regression tests failed on the old code with the same `EPERM`.
- Fix: D-010. The same stress test now gives 0 failures in both cases.
- Mistakes on the way: `Promise.withResolvers` did not typecheck against our ES2023 setting (rewritten), and its
  smoke-test script first called a wrong URL.
- Checked on the real server: the stuck run was marked `FAILED`, and five demo runs completed while being polled nonstop.

### Session 3, part 2: beyond the happy path (my request: "improved version for 3 years SDE")
- The AI compared the code with what a reviewer would expect and proposed four gaps: no human decision after a failure,
  no UI tests, no CI, no visible cost. It advised **against** adding Postgres, Redis or Kubernetes just to match a stack.
- **Bugs in its own earlier code**, all in the UI it had only "verified" by building it and calling the API:
  - after clicking Approve, the page stopped updating (found by reading; a test failed on the old code)
  - one failed request stopped updates for good (a test failed on the old code)
  - the diff hid most added lines, because they were laid out side by side. Every test was green; only a screenshot of
    the real page showed it
- Running the CI steps on Linux before the first push found three failing tests. One path rule behaved differently
  there and was fixed; one test wrongly assumed that upper and lower case never matter.
- **Mistake:** the AI's browser test used the same demo folder as the app I had open, and made my own run fail
  ("workspace changed since the run started"). The safety check did its job. Later tests used separate folders.

### Session 4 (2026-12-18 morning): from branch to pull request (my request: "read from git, make the changes and raise a PR")
- The AI proposed the design first: cloning only from GitHub, pushing only when I click, and me creating the PR on
  GitHub's page so the app needs no token. I chose to clone repositories myself, so it built only the PR step.
- **Its own test design was wrong first time:** one test pushed to a real `github.com` address, which uses the network
  and could reach my stored GitHub login. It noticed this after the tests passed and changed the test to push to a
  local repository that only looks like GitHub.
- Checked with real git: only the changed files are committed (an unrelated file of mine stayed untouched), a second
  push is refused, and nothing is committed if I edited the files after the review. A browser run ended with GitHub's
  pull request link.
