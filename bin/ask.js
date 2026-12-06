#!/usr/bin/env node
'use strict';
// CLI that Claude Code sessions use to ask the user questions through Prompter.

const fs = require('fs');
const path = require('path');
const http = require('http');
const store = require('../lib/store');

const PORT = Number(process.env.PROMPTER_PORT) || 7337;
const UI_URL = `http://localhost:${PORT}`;

const HELP = `Prompter: ask the user a question and get the answer back.

Every question carries a "project" label, and the UI groups questions by it. Reuse an
existing label whenever the question belongs to that work (run "ask projects" first).
Only start a new label for genuinely separate work.

  ask projects [--json]
      List the project labels already in use, with question counts.
  ask create <file.json | ->  [--wait] [--timeout <sec>] [--force]
      Validate and queue a question, then print its id. Use "-" to read JSON from stdin.
      --wait     block until the user answers (same as running "ask wait <id>" next)
      --force    queue it even if the self-containment linter warns
  ask wait <id> [--timeout <sec>] [--json]
      Block until the question is answered, skipped or withdrawn, then print the result.
      Exit codes: 0 answered, 2 skipped (decide yourself), 3 timed out, 4 withdrawn, 1 error.
  ask get <id> [--json]        Print a question's current status and answer.
  ask list [--all] [--project <label>] [--json]
  ask validate <file.json | -> Check a question without queueing it.
  ask withdraw <id> [reason]   Cancel a pending question the session no longer needs answered.
  ask schema                   Print a template question.

Queue folder: ${store.DIR}
UI: ${UI_URL}   (start it with: node "${path.join(__dirname, '..', 'server.js')}")`;

const TEMPLATE = {
  project: 'Project label. Reuse one from "ask projects" when it fits, e.g. "Billing service"',
  title: 'Short headline for the decision (3-100 chars)',
  task: 'One line saying what this session is working on, e.g. "Adding CSV export to the billing-service reports page"',
  context: 'Everything needed to answer, written for someone who has seen none of the session: what is being built, the current state, the constraint or finding that forces the choice, and the trade-offs. Name files, versions and numbers explicitly.',
  question: 'The single decision you need, ending with a question mark?',
  options: [
    { label: 'Concrete choice A', description: 'What happens if chosen, and its cost or risk.', recommended: true },
    { label: 'Concrete choice B', description: 'What happens if chosen, and its cost or risk.' },
  ],
  multi_select: false,
  allow_other: true,
  priority: 'normal',
};

const VALUE_FLAGS = ['timeout', 'project'];

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (VALUE_FLAGS.includes(key)) flags[key] = argv[++i];
      else flags[key] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function readInput(src) {
  if (!src) fail('Give a JSON file path, or "-" to read from stdin.');
  const text = src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(src, 'utf8');
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    fail(`Input is not valid JSON: ${e.message}`);
  }
}

function fail(msg, code = 1) {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

function printIssues(errors = [], warnings = []) {
  if (errors.length) process.stderr.write(`Errors:\n${errors.map((e) => `  - ${e}`).join('\n')}\n`);
  if (warnings.length) process.stderr.write(`Warnings:\n${warnings.map((w) => `  - ${w}`).join('\n')}\n`);
}

function printProjects(projects, stream = process.stdout) {
  if (!projects.length) return stream.write('No projects yet.\n');
  for (const p of projects) stream.write(`"${p.name}"  (${p.pending} pending, ${p.total} total)\n`);
}

function uiRunning() {
  return new Promise((resolve) => {
    const req = http.get(`${UI_URL}/api/health`, { timeout: 600 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function describe(rec) {
  const lines = [`${rec.status.toUpperCase()}  ${rec.id}  [${rec.project}]  "${rec.title}"`];
  if (rec.status === 'answered' && rec.answer) {
    const a = rec.answer;
    a.selected.forEach((k, i) => lines.push(`Selected: ${k}. ${a.selected_labels[i]}`));
    if (a.other) lines.push(`Written answer: ${a.other}`);
    if (a.note) lines.push(`Note from user: ${a.note}`);
  } else if (rec.status === 'skipped') {
    lines.push('The user skipped this question: they did not weigh in and do not want to. Proceed with your own best judgment (your recommended option, if you gave one). This is not approval of any option. Do not ask this question again. Say which choice you made in your final report.');
  } else if (rec.status === 'withdrawn') {
    lines.push(`Withdrawn by the session${rec.closed_reason ? `: ${rec.closed_reason}` : '.'}`);
  }
  return lines.join('\n');
}

const EXIT = { answered: 0, skipped: 2, withdrawn: 4 };

async function waitFor(id, flags) {
  const timeoutMs = flags.timeout ? Number(flags.timeout) * 1000 : 0;
  const start = Date.now();
  store.get(id); // fail fast on a bad id
  for (;;) {
    const rec = store.get(id);
    if (rec.status !== 'pending') {
      process.stdout.write(`${flags.json ? JSON.stringify(rec, null, 2) : describe(rec)}\n`);
      process.exit(EXIT[rec.status] ?? 1);
    }
    if (timeoutMs && Date.now() - start >= timeoutMs) {
      process.stdout.write(`TIMEOUT  ${id}  still pending after ${flags.timeout}s. Run "ask wait ${id}" again to keep waiting.\n`);
      process.exit(3);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parseArgs(rest);
  try {
    switch (cmd) {
      case 'projects':
        if (flags.json) process.stdout.write(`${JSON.stringify(store.listProjects(), null, 2)}\n`);
        else printProjects(store.listProjects());
        break;
      case 'create': {
        const input = readInput(pos[0]);
        let result;
        try {
          result = store.create(input, { force: !!flags.force, cwd: process.cwd() });
        } catch (e) {
          if (!e.errors && !e.warnings) throw e;
          process.stderr.write(`${e.message}\n`);
          printIssues(e.errors, e.warnings);
          if (e.errors && e.errors.some((x) => x.includes('"project"'))) {
            process.stderr.write('\nProject labels already in use:\n');
            printProjects(store.listProjects(), process.stderr);
          }
          process.exit(1);
        }
        const { record, warnings, project } = result;
        if (warnings.length) printIssues([], warnings);
        process.stdout.write(`QUEUED  ${record.id}  in project "${record.project}"\n`);
        if (project.isNew) {
          let msg = `(This started a new project, "${record.project}".`;
          if (project.similar.length) {
            msg += ` Similar existing projects: ${project.similar.map((p) => `"${p.name}"`).join(', ')}. If later questions belong to one of those, use its exact label.`;
          }
          process.stdout.write(`${msg})\n`);
        }
        if (!(await uiRunning())) {
          process.stdout.write(`(The Prompter UI is not running. The user can start it with: node "${path.join(__dirname, '..', 'server.js')}" --open)\n`);
        } else {
          process.stdout.write(`The user can answer at ${UI_URL}/#${record.id}\n`);
        }
        if (flags.wait) await waitFor(record.id, flags);
        break;
      }
      case 'wait':
        if (!pos[0]) fail('Usage: ask wait <id>');
        await waitFor(pos[0], flags);
        break;
      case 'get': {
        const rec = store.get(pos[0]);
        process.stdout.write(`${flags.json ? JSON.stringify(rec, null, 2) : describe(rec)}\n`);
        break;
      }
      case 'list': {
        const key = flags.project ? store.projectKey(flags.project) : null;
        const all = store.list()
          .filter((r) => (flags.all || r.status === 'pending') && (!key || store.projectKey(r.project) === key))
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        if (flags.json) process.stdout.write(`${JSON.stringify(all, null, 2)}\n`);
        else if (!all.length) process.stdout.write('No questions.\n');
        else all.forEach((r) => process.stdout.write(`${r.status.padEnd(9)} ${r.id}  [${r.project}] [${r.priority}] ${r.title}\n`));
        break;
      }
      case 'validate': {
        const { errors, warnings } = store.validateQuestion(readInput(pos[0]));
        printIssues(errors, warnings);
        if (errors.length) process.exit(1);
        process.stdout.write(warnings.length ? 'Valid, with warnings (create needs --force or fixes).\n' : 'Valid.\n');
        break;
      }
      case 'withdraw': {
        const rec = store.close(pos[0], 'withdrawn', pos.slice(1).join(' '));
        process.stdout.write(`${describe(rec)}\n`);
        break;
      }
      case 'schema':
        process.stdout.write(`${JSON.stringify(TEMPLATE, null, 2)}\n`);
        break;
      default:
        process.stdout.write(`${HELP}\n`);
        if (cmd && cmd !== 'help' && cmd !== '--help') process.exit(1);
    }
  } catch (e) {
    fail(e.message);
  }
}

main();
