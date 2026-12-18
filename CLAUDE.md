# CLAUDE.md

Read [AGENTS.md](AGENTS.md). It is the single source of rules for every coding agent in this repo, Claude Code included. Do not copy its rules here; keep one copy so the two never drift.

Notes specific to Claude Code:

- Skills live in `.agents/skills/`; `.claude/skills` is a symlink to it, so the same `SKILL.md` files load in both Tirion and Claude Code.
- Tirion is the hackathon's required build tool. Use Claude Code for review, docs and planning if you like, but build features with Tirion and list Claude Code in the README tools section if you use it.
- Tirion only reads `CLAUDE.md` as a fallback when no `AGENTS.md` exists (`instruction_fallback_filenames`). Because `AGENTS.md` exists, Tirion ignores this file. That is intended.
- Start each session with: "Read AGENTS.md and PLAN.md, take the next task."
