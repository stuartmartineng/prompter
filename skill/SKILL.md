---
name: ask-user
description: Ask the user a question through the Prompter queue, and get the answer back, whenever you need a decision, preference, approval or missing fact from them. Use this instead of the AskUserQuestion tool and instead of asking in chat. It covers the required question format (title, context, question, options), how to make a question self-contained, and how to wait for the answer.
---

# Asking the user a question (Prompter)

The user answers questions from all of their Claude Code sessions in one web UI. A question
must be **self-contained**: they read it cold, possibly hours later and next to questions from
other sessions, with none of your conversation visible.

CLI (run it with the Bash tool):

```
node "{{PROMPTER_DIR}}/bin/ask.js" <command>
```

The full format is in `{{PROMPTER_DIR}}/FORMAT.md`.

## When to ask

Ask only when a decision is genuinely the user's: product or behaviour choices, trade-offs with
real cost, anything destructive or outward-facing, or facts you can't find out yourself. Don't ask
about things you can settle from the code, the docs or a sensible convention. Pick the default,
mention it in your final report and carry on.

Batch related uncertainties into separate questions now. Don't drip-feed them one at a time.

## 1. Pick a project label

Every question has a `project` label; the UI sorts questions into groups by it. First run:

```bash
node "{{PROMPTER_DIR}}/bin/ask.js" projects
```

If one of the listed labels is the work your question belongs to, use it **exactly**. Only make
up a new label for genuinely separate work: a short, human-readable name for the product, repo
or initiative (e.g. "Billing service"), not the task or ticket. Never create a project per
question, and don't create variants of an existing one. If `create` notes that your new label
resembles an existing one, use the existing label for your next questions.

## 2. Write the question

```bash
node "{{PROMPTER_DIR}}/bin/ask.js" create - <<'EOF'
{
  "project": "Existing or new project label",
  "title": "Headline naming the decision",
  "task": "One line on what this session is working on",
  "context": "What is being built, current state, what forced this choice, constraints and trade-offs. Real file names, versions, numbers.",
  "question": "One specific decision, ending with a question mark?",
  "options": [
    { "label": "Concrete choice", "description": "What happens if chosen: effect, cost, risk.", "recommended": true },
    { "label": "Another concrete choice", "description": "What happens if chosen: effect, cost, risk." }
  ],
  "priority": "normal"
}
EOF
```

Fields: `project`, `title`, `context`, `question` and `options` (2–8) are required. `task`, `multi_select`
(default false), `allow_other` (default true, gives a free-text box, so never add an "Other"
option) and `priority` (`blocking` | `normal` | `low`) are optional. Unknown fields are rejected.

### Media (optional)

When seeing or hearing something makes the decision easier (screenshots, mockups, charts, a
GIF of a bug, a video clip, a sound), attach it. Use `"media"` on the question, or on an option
when the file *is* that option:

```json
"media": [
  { "path": "screenshots/checkout-before.png", "caption": "Checkout page today: the total is below the fold" },
  { "path": "screenshots/checkout-after.png", "caption": "With the sticky total bar" }
]
```

Paths are local files (relative to your working folder). Images, GIFs, video and audio are
supported, up to 10 per list and 200 MB per file. Several files show as a carousel. Files are
copied into the queue, so temporary files are fine. Captions say what the file shows. The text
must still be enough to answer without the media.

### Self-containment checklist (the linter enforces part of this)

- No references to the conversation: "as discussed", "the plan above", "Option 2", "your earlier suggestion".
- No names you made up (planned classes, "Plan B", "approach X") unless the context explains them.
- Every option's label and description say what it *is* and what happens. Don't make the reader look anything up.
- Name real files, commands, versions, error text and numbers explicitly.
- Mark your recommendation with `"recommended": true` and give the reason in its description.
- One decision per question. Split compound questions.

If `create` prints warnings, rewrite the text. Use `--force` only when a warning is a false positive.

## 3. Wait for the answer

`create` prints `QUEUED  q_...`. Then:

- **If you can do other useful work meanwhile:** run `node ".../ask.js" wait <id>` with the Bash
  tool's `run_in_background: true`. You are notified when the user answers. Keep working on parts
  that don't depend on the answer.
- **If you're blocked:** run `node ".../ask.js" wait <id> --timeout 540` in the foreground. On a
  timeout (exit code 3) run it again. The question stays queued; don't re-create it.

`wait` exit codes: 0 answered, 2 skipped, 3 timeout, 4 withdrawn.

## 4. Act on the answer

- **Answered:** follow the selected option(s). A written answer or note from the user overrides
  or refines the option. Read it carefully.
- **Skipped:** the user skimmed it at most and chose not to weigh in. They may never read it.
  Carry on using your own best judgment, usually your recommended option. Don't describe the
  choice as the user's decision or approval, and don't ask the same question again. State the
  choice you made, and why, in your final report.
- **No longer needed:** if things change and the answer won't matter, run
  `node ".../ask.js" withdraw <id> "reason"` so it leaves the user's queue.

If create says the UI isn't running, tell the user once in chat that they can start it with
`node {{PROMPTER_DIR}}/server.js --open`. Questions are still queued and show up
when they open it.
