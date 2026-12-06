# Prompter question format (v1)

A question is one JSON object. It must be **self-contained**: a person who has seen none of the
session should be able to read it cold, possibly hours later and next to questions from other
sessions, and answer it with confidence.

## Fields

| Field          | Required | Type                               | Rules |
|----------------|----------|------------------------------------|-------|
| `project`      | yes      | string, 2–60 chars                 | A label naming the work this question belongs to, e.g. "Billing service". The UI groups questions by it. Reuse an existing label when it fits (`ask projects` lists them). See [Projects](#projects). |
| `title`        | yes      | string, 3–100 chars                | A headline naming the decision, e.g. "Database for the order-history service". Not "Quick question". |
| `context`      | yes      | string, 20–6000 chars              | Everything needed to decide: what is being built, the current state, what forced the choice, constraints, trade-offs. Supports `` `code` ``, fenced ```` ``` ```` blocks and `**bold**`. |
| `question`     | yes      | string, 5–1000 chars               | One decision, phrased as a question ending in `?`. |
| `options`      | yes      | array of 2–8 option objects        | Concrete, mutually exclusive choices (unless `multi_select`). Keys `1`, `2`, `3`… are assigned in order. |
| `options[].label`       | yes | string, 1–120 chars        | The choice itself, e.g. "PostgreSQL 16 on the existing RDS instance". |
| `options[].description` | no  | string, ≤1500 chars        | What happens if chosen: consequences, cost, risk, effort. |
| `options[].recommended` | no  | boolean                    | Marks the agent's recommendation. At most one in single-select. |
| `task`         | no (recommended) | string, 3–200 chars        | One line saying what the session is working on, so the user can tell sessions apart. |
| `multi_select` | no       | boolean, default `false`           | Allow choosing several options. |
| `allow_other`  | no       | boolean, default `true`            | Show a free-text answer box. Don't add an "Other" option yourself. |
| `priority`     | no       | `"blocking"` \| `"normal"` \| `"low"` | `blocking`: the session cannot make progress without it. |
| `media`        | no       | array of up to 10 media objects    | Images, GIFs, video or audio shown with the question. Several files appear as a carousel. See [Media](#media). |
| `options[].media` | no    | array of up to 10 media objects    | Media shown inside one option's card, e.g. the mockup or sound that option stands for. |

Unknown fields are rejected. The session's working folder is recorded automatically as `source_path`.

## Media

A media object is `{ "path": "...", "caption": "...", "alt": "..." }`:

| Field     | Required | Rules |
|-----------|----------|-------|
| `path`    | yes      | A local file, absolute or relative to the folder `ask create` runs in. |
| `caption` | no       | ≤300 chars, shown under the media. Say what the reader is looking at. |
| `alt`     | no       | ≤300 chars, a text description for accessibility. |

- **Supported types:** images (`.png .jpg .jpeg .gif .webp .avif .bmp .svg`),
  video (`.mp4 .m4v .webm .mov .ogv`) and audio (`.mp3 .wav .ogg .oga .opus .m4a .aac .flac`).
  GIFs animate; video and audio play inline.
- **Limit:** 200 MB per file.
- `ask create` copies each file into the queue (`media/<question id>/`), so the question keeps
  working if the original moves or is deleted.
- Media supports the context; it doesn't replace it. The question must still make sense from the
  text, and each caption should say what the file shows.

## Projects

A project is only a label on each question; the UI reads it to sort questions into groups. There
is nothing to create or manage, and the user never manages projects.

- **Reuse before inventing.** Run `ask projects` and use an existing label, spelled exactly, when the
  question belongs to that work. Don't start a new project per question, or near-duplicates like
  "Billing service" and "Billing API" for the same codebase.
- **New labels are fine for new work.** If nothing fits, write a short, human-readable name for the
  product, repo or initiative. Don't use a task name or ticket.
- Labels that differ only in case or punctuation ("billing-service" vs "Billing Service") are
  treated as the same project and stored with the existing spelling.
- If a new label looks similar to an existing one, `ask create` still queues the question and
  prints a note naming the similar labels.

## The self-containment rule

The question must not depend on anything the user can't see in the question itself:

- **Don't** refer to earlier messages, plans or lists: "as discussed", "the approach above", "Option 2", "the earlier proposal".
- **Don't** use names the agent made up (a `FooAdapter` class it has only planned, "Plan B", "the fast path") unless the context says what they are.
- **Do** name real files, functions, versions, numbers and error messages explicitly.
- **Do** state what each option *means* in the option itself. Don't just give a label that pointed to something elsewhere.

`ask create` runs a linter for back-references like these. A warning blocks the question unless
`--force` is passed. Errors always block.

## Example

```json
{
  "project": "Billing service",
  "title": "How to store uploaded invoice PDFs",
  "task": "Adding PDF invoice upload to the billing-service admin page",
  "context": "billing-service (Node 20, Express) now accepts invoice PDF uploads up to 20 MB from the admin page. Files currently land in the container's /tmp and are lost on redeploy. The service already runs on AWS ECS and has an IAM role with S3 access to the bucket `acme-billing-exports`. Expected volume is about 300 uploads a day. Invoices must be kept for 7 years for tax compliance.",
  "question": "Where should uploaded invoice PDFs be stored?",
  "options": [
    {
      "label": "New prefix in the existing S3 bucket acme-billing-exports",
      "description": "No new infrastructure; reuse the current IAM role. Add a lifecycle rule moving files to Glacier after 1 year. About 1 hour of work.",
      "recommended": true
    },
    {
      "label": "A new dedicated S3 bucket with Object Lock",
      "description": "Object Lock enforces the 7-year retention so files can't be deleted early. Needs a new bucket, an IAM policy change and Terraform updates. About half a day."
    },
    {
      "label": "PostgreSQL bytea column in the invoices table",
      "description": "Keeps everything in one place and inside transactions, but grows the database by about 2 GB a month and slows backups."
    }
  ],
  "priority": "blocking"
}
```

## Answer record

After the user answers, `ask wait <id>` prints:

```
ANSWERED  q_20261205203011_a1b2c3  [Billing service]  "How to store uploaded invoice PDFs"
Selected: 2. A new dedicated S3 bucket with Object Lock
Note from user: Use Terraform module infra/modules/s3-locked.
```

With `--json` you get the full record. Its `answer` field holds `{ selected: ["2"], selected_labels: [...], other: string|null, note: string|null, answered_at }`.

Statuses: `pending`, `answered`, `skipped` (the user didn't weigh in and doesn't intend to; decide yourself, without treating it as approval of any option),
`withdrawn` (the session cancelled it).
