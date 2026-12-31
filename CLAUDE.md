# Instructions for worker sessions
Read SPEC.md and, for any screen, DESIGN.md before each task. DESIGN.md wins over every skill.
- Node 22 or newer, ES modules, no build step, no framework. Allowed packages: playwright (judge only). Use node:sqlite, node:http, node:test.
- Do only what the brief lists. Another worker may be editing other files: commit by path, never `git add -A`, never rewrite history, never push.
- Git: small honest commits. No Claude or AI attribution lines. Check `git log -1 --format=%B` has none.
- Run `node --test` before finishing and paste real output. "Verified" means you ran it.
- Never read or print .env files or keys. Never deploy, create Fly resources, post or send unless the brief says so.
- If a step fails twice or something is ambiguous, stop and report.
- Plain words in all visible text. Never invent numbers, users or results.
Report: TASK, STATUS, FILES CHANGED, COMMANDS + RESULT, ACCEPTANCE CHECKS (pass/fail), NOTES.
