# Design Tools

Instructions for AI agents working in this repo.

## Start here

**Load the `design-tools` skill before reading or changing any code:
[`.claude/skills/design-tools/SKILL.md`](.claude/skills/design-tools/SKILL.md).**

It is the repo index — what the app is, how data flows through each of the five
tabs, where each concern lives, and the conventions and traps (the two colour
implementations that must stay in sync, blob-store rules, `isBlobKey`,
proxying, the IIFE requirement, the non-interactive `dev`). `CLAUDE.md` is the
architecture reference — read it before changing things.

Agents without skill support should read the skill directly, then `CLAUDE.md`.

## Rules

- Change `colorName`/`deltaE`/merge threshold in **both**
  `frontend/src/lib/color.ts` and `backend/src/lib/palette.ts`.
- `dev` must stay non-interactive; `kill_port` must stay scoped to
  `-sTCP:LISTEN`.
- Board pixels never go in Postgres; deleting a board deletes rows, not blobs.
- The smoke test creates and deletes its own board, never real data.