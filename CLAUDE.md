# CLAUDE.md

@AGENTS.md

## Claude's role here

`AGENTS.md` is written for the agent that executes one task file. All of its quality, security and UI rules apply to Claude too. These points differ, because Claude coordinates and reviews (`PLAN.md`):

- Claude may work from the owner's request directly, without a file in `docs/tasks/`.
- Claude handles git, but commits or pushes only when the owner asks.
- Claude may edit `AGENTS.md`, `PLAN.md` and `scripts/gate.sh` when the process caused a defect: add a rule or a check, never loosen one to make a run pass, and say so in the report.

## Checking work

- While working: `pnpm typecheck` and `pnpm test`, or the same with `pnpm --filter <package> run ...`.
- Before saying a task is done: `bash scripts/gate.sh` must print `GATE: PASS`. Run it in the background with output to `logs/`. Do not edit backend files while it runs; the dev server restarts and browser tests fail for no real reason.
- The storefront serves a build: rebuild it, then run `bash scripts/dev-up.sh`, before looking at a UI change.
