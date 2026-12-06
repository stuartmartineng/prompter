# Prompter

A question queue for Claude Code sessions. Sessions ask you structured, self-contained questions.
You answer them all in one local web UI, and each session gets its answer back.

```
Claude session ──ask create──▶ ~/.claude/questions/q_*.json ◀──── UI (localhost:7337) ◀── you
Claude session ◀──ask wait────┘
```

No dependencies; needs Node 18+.

## Use it

```bash
npm start                  # opens http://localhost:7337
npm run install-skill      # (re)install the ask-user skill into ~/.claude/skills
npm test                   # smoke test (uses a temp folder and port)
node scripts/make-sample-media.js   # regenerate examples/media for demo questions
```

- **Format:** [FORMAT.md](FORMAT.md)
- **Session instructions:** [skill/SKILL.md](skill/SKILL.md), installed as the `ask-user` skill
- **CLI:** `node bin/ask.js help`

## UI keys

`j`/`k` or arrows move through the list · `1`–`8` pick an option · `S` marks "I don't care" · `Shift+Enter` submits ·
`/` jumps to search · `Esc` leaves a text box.

## Settings

| Env var         | Default                 |
|-----------------|-------------------------|
| `PROMPTER_DIR`  | `~/.claude/questions`   |
| `PROMPTER_PORT` | `7337`                  |
