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
