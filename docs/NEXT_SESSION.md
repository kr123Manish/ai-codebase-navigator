# Next Session

_Updated: 2026-12-17 ~00:00 IST (Session 2, autopilot)_

1. **Accomplished:** M0–M4 working end to end in demo mode. M3: edit applier, git helper, implement/verify/review/
   report stages, orchestrator, REST API. M4: React UI. Sample repo + ticket INV-42. README. D-008, D-009.
2. **Current stage:** M5 (demo + submission). Live Claude run still not done (no credentials).
3. **Last completed step:** full demo flow driven through the live server API: COMPLETED, tests exit 0, review looks_good.
4. **Incomplete task:** live Claude run; UI was verified by API calls and successful build, **not yet by a human
   clicking through it in a browser**.
5. **Files being worked on:** `server/src/**`, `web/src/**`, `examples/**`, `README.md`.
6. **Commands executed:** `npm test`, `npm run typecheck`, `npm run build`, `node server/dist/index.js` + scripted API run.
7. **Latest test results:** 14 files passed + 1 skipped; **158 passed, 3 skipped**.
8. **Errors / blockers:** credentials for the Claude mode (`ant auth login` or `ANTHROPIC_API_KEY`).
9. **Next three actions:**
   1. User clicks through the demo in the browser; fix UI issues found.
   2. Live run with credentials (test/live + one UI run in Claude mode); record cost, plan quality, and whether
      the README injection was ignored. Paste the results into AI_JOURNAL.
   3. M5: second sample ticket (ambiguous one, to show open questions), screen recording, polish README and journal.
10. **Resume instructions:** follow CLAUDE.md §8. Branch `develop`. Start the app: `npm start` → http://127.0.0.1:3001.
