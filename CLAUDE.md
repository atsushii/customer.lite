@AGENTS.md
@AGENTS.cloud.md

## Claude Code

- `AGENTS.md` above is the single source of truth. Edit it, not this file, when a rule applies to all agents.
- The `@AGENTS.cloud.md` import loads private cloud rules in the private repository. In the open-source edition the file is absent and Claude Code skips the import silently.
- Skills live in `.agents/skills/`, which Codex reads. `.claude/skills` is a symlink to that directory, so add or edit skills only in `.agents/skills/`.
