'use strict';
// Shared question store: one JSON file per question in a queue directory.
// Used by both the CLI (bin/ask.js) and the UI server (server.js).
//
// A "project" is just a label on each question. The UI groups questions by it.
// There is no project registry. Agents are encouraged to reuse existing labels.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DIR = process.env.PROMPTER_DIR || path.join(os.homedir(), '.claude', 'questions');
const ID_RE = /^q_\d{14}_[0-9a-f]{6}$/;
const PRIORITIES = ['blocking', 'normal', 'low'];
const STATUSES = ['pending', 'answered', 'skipped', 'withdrawn'];
const QUESTION_FIELDS = new Set([
  'project', 'title', 'context', 'question', 'options', 'multi_select', 'allow_other', 'priority', 'task', 'media',
]);
const OPTION_FIELDS = new Set(['label', 'description', 'recommended', 'media']);
const MEDIA_FIELDS = new Set(['path', 'caption', 'alt']);
const MAX_OPTIONS = 8;

// Media files are copied into the queue (media/<question id>/) so questions stay self-contained.
const MEDIA_DIR = path.join(DIR, 'media');
const MAX_MEDIA_PER_ITEM = 10;
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
const MEDIA_TYPES = {
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'],
  '.gif': ['image', 'image/gif'], '.webp': ['image', 'image/webp'], '.avif': ['image', 'image/avif'],
  '.bmp': ['image', 'image/bmp'], '.svg': ['image', 'image/svg+xml'],
  '.mp4': ['video', 'video/mp4'], '.m4v': ['video', 'video/mp4'], '.webm': ['video', 'video/webm'],
  '.mov': ['video', 'video/quicktime'], '.ogv': ['video', 'video/ogg'],
  '.mp3': ['audio', 'audio/mpeg'], '.wav': ['audio', 'audio/wav'], '.ogg': ['audio', 'audio/ogg'],
  '.oga': ['audio', 'audio/ogg'], '.opus': ['audio', 'audio/ogg'], '.m4a': ['audio', 'audio/mp4'],
  '.aac': ['audio', 'audio/aac'], '.flac': ['audio', 'audio/flac'],
};

// Phrases that usually mean the question leans on context the user can't see.
const BACKREF_PATTERNS = [
  [/\bas (?:i |we |you )?(?:mentioned|discussed|noted|described|said|shown|explained|outlined)\b/i, 'refers to something "mentioned/discussed" elsewhere'],
  [/\b(?:see|from|in|per) (?:above|below|earlier|before|the previous (?:message|step|turn|response))\b/i, 'points to "above/earlier/previous" content'],
  [/\b(?:the|my|our|your) (?:earlier|previous|prior|above|aforementioned|original) (?:plan|options?|proposals?|approach(?:es)?|message|suggestions?|list|steps?|idea|design|analysis)\b/i, 'refers to an earlier plan/option/proposal without restating it'],
  [/\baforementioned\b/i, 'uses "aforementioned"'],
  [/\b(?:we|you|i) (?:discussed|agreed|decided|talked about|went over)\b/i, 'refers to a prior discussion'],
  [/\b(?:this|the|our) (?:conversation|chat|thread)\b/i, 'refers to the conversation itself'],
  [/\b(?:option|approach|plan|proposal|step|phase|variant|alternative) #?\d+\b/i, 'refers to a numbered item (e.g. "Option 2"); name it and say what it is instead'],
];

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

function newId() {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `q_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

function filePath(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw httpError(400, `Invalid question id: ${id}`);
  return path.join(DIR, `${id}.json`);
}

function httpError(status, message, extra) {
  const e = new Error(message);
  e.status = status;
  if (extra) Object.assign(e, extra);
  return e;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Write via temp file + rename so readers never see a half-written file.
// Windows can briefly refuse the rename if another process has the file open; retry.
function writeAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(2).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, p);
      return;
    } catch (e) {
      if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
        try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
        throw e;
      }
      sleepSync(25);
    }
  }
}

function readJson(p) {
  for (let i = 0; ; i++) {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      if (i >= 5) throw e;
      sleepSync(25);
    }
  }
}

// ---------- projects (labels) ----------

// "Billing Service", "billing-service" and "billing_service " all share one key.
function projectKey(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function projectWords(name) {
  return new Set(String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
}

// Every project label in use, with question counts. Agents read this to reuse a label.
function listProjects() {
  const by = new Map();
  for (const q of list()) {
    if (!q.project) continue;
    const key = projectKey(q.project);
    const p = by.get(key) || { name: q.project, pending: 0, total: 0, last_activity: '' };
    p.total++;
    if (q.status === 'pending') p.pending++;
    if (q.updated_at > p.last_activity) p.last_activity = q.updated_at;
    by.set(key, p);
  }
  return [...by.values()].sort((a, b) => b.last_activity.localeCompare(a.last_activity));
}

// Match a label to an existing spelling when only case or punctuation differs.
// Flag (but never block) labels that only look similar to existing ones.
function canonicalProject(name) {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  const projects = listProjects();
  const exact = projects.find((p) => projectKey(p.name) === projectKey(trimmed));
  if (exact) return { name: exact.name, isNew: false, similar: [] };
  const mine = projectWords(trimmed);
  const similar = projects.filter((p) => {
    const k1 = projectKey(p.name);
    const k2 = projectKey(trimmed);
    if (k1.includes(k2) || k2.includes(k1)) return true;
    // Similar when at least half the words of the shorter label are shared:
    // "Billing API" ~ "Billing Service", but not "Recipe site (test)" ~ "Weather app (test)".
    const theirs = projectWords(p.name);
    const shared = [...theirs].filter((w) => mine.has(w)).length;
    return shared > 0 && shared / Math.min(theirs.size, mine.size) >= 0.5;
  });
  return { name: trimmed, isNew: true, similar };
}

// ---------- validation ----------

function checkString(q, key, min, max, required, errors) {
  const v = q[key];
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (required) errors.push(`"${key}" is required.`);
    return;
  }
  if (typeof v !== 'string') return errors.push(`"${key}" must be a string.`);
  const len = v.trim().length;
  if (len < min) errors.push(`"${key}" must be at least ${min} characters (got ${len}).`);
  if (len > max) errors.push(`"${key}" must be at most ${max} characters (got ${len}).`);
}

function lintText(label, text, warnings) {
  if (typeof text !== 'string') return;
  for (const [re, why] of BACKREF_PATTERNS) {
    const m = text.match(re);
    if (m) warnings.push(`${label} ${why}: "${m[0]}". Restate the details so the question stands on its own.`);
  }
}

// Shape checks only; file checks happen in prepareMedia (they need the caller's folder).
function checkMediaList(list, where, errors, warnings) {
  if (list === undefined) return;
  if (!Array.isArray(list)) return errors.push(`${where} must be an array of { "path", "caption", "alt" } objects.`);
  if (list.length > MAX_MEDIA_PER_ITEM) errors.push(`${where} can have at most ${MAX_MEDIA_PER_ITEM} files.`);
  list.forEach((m, i) => {
    const at = `${where}[${i}]`;
    if (!m || typeof m !== 'object' || Array.isArray(m)) return errors.push(`${at} must be an object with a "path".`);
    for (const k of Object.keys(m)) {
      if (!MEDIA_FIELDS.has(k)) errors.push(`${at}: unknown field "${k}". Allowed: ${[...MEDIA_FIELDS].join(', ')}.`);
    }
    const sub = [];
    checkString(m, 'path', 1, 1000, true, sub);
    checkString(m, 'caption', 1, 300, false, sub);
    checkString(m, 'alt', 1, 300, false, sub);
    sub.forEach((s) => errors.push(`${at}: ${s}`));
    if (typeof m.path === 'string' && !MEDIA_TYPES[path.extname(m.path).toLowerCase()]) {
      errors.push(`${at}: unsupported file type "${path.extname(m.path) || m.path}". Supported: ${Object.keys(MEDIA_TYPES).join(' ')}.`);
    }
    lintText(`${at}.caption`, m.caption, warnings);
  });
}

function validateQuestion(q) {
  const errors = [];
  const warnings = [];
  if (!q || typeof q !== 'object' || Array.isArray(q)) {
    return { errors: ['Question must be a JSON object.'], warnings };
  }
  for (const k of Object.keys(q)) {
    if (!QUESTION_FIELDS.has(k)) errors.push(`Unknown field "${k}". Allowed: ${[...QUESTION_FIELDS].join(', ')}.`);
  }
  checkString(q, 'project', 2, 60, true, errors);
  checkString(q, 'title', 3, 100, true, errors);
  checkString(q, 'context', 20, 6000, true, errors);
  checkString(q, 'question', 5, 1000, true, errors);
  checkString(q, 'task', 3, 200, false, errors);

  if (q.priority !== undefined && !PRIORITIES.includes(q.priority)) {
    errors.push(`"priority" must be one of: ${PRIORITIES.join(', ')}.`);
  }
  for (const k of ['multi_select', 'allow_other']) {
    if (q[k] !== undefined && typeof q[k] !== 'boolean') errors.push(`"${k}" must be true or false.`);
  }

  if (!Array.isArray(q.options)) {
    errors.push('"options" is required and must be an array.');
  } else {
    if (q.options.length < 2) errors.push('"options" needs at least 2 entries.');
    if (q.options.length > MAX_OPTIONS) errors.push(`"options" can have at most ${MAX_OPTIONS} entries.`);
    const seen = new Set();
    let recommended = 0;
    q.options.forEach((o, i) => {
      const where = `options[${i}]`;
      if (!o || typeof o !== 'object' || Array.isArray(o)) return errors.push(`${where} must be an object with a "label".`);
      for (const k of Object.keys(o)) {
        if (!OPTION_FIELDS.has(k)) errors.push(`${where}: unknown field "${k}". Allowed: ${[...OPTION_FIELDS].join(', ')}.`);
      }
      const sub = [];
      checkString(o, 'label', 1, 120, true, sub);
      checkString(o, 'description', 1, 1500, false, sub);
      sub.forEach((s) => errors.push(`${where}: ${s}`));
      if (o.recommended !== undefined && typeof o.recommended !== 'boolean') errors.push(`${where}: "recommended" must be true or false.`);
      if (o.recommended === true) recommended++;
      if (typeof o.label === 'string') {
        const norm = o.label.trim().toLowerCase();
        if (seen.has(norm)) errors.push(`${where}: duplicate label "${o.label}".`);
        seen.add(norm);
        if (/^(other|something else|none of the above)\b/i.test(o.label.trim())) {
          warnings.push(`${where}: don't add an "${o.label.trim()}" option. The UI always offers a free-text answer unless allow_other is false.`);
        }
        lintText(`${where}.label`, o.label, warnings);
      }
      lintText(`${where}.description`, o.description, warnings);
      checkMediaList(o.media, `${where}.media`, errors, warnings);
    });
    if (recommended > 1 && q.multi_select !== true) {
      errors.push('Only one option can be "recommended" in a single-select question.');
    }
  }

  checkMediaList(q.media, 'media', errors, warnings);
  lintText('title', q.title, warnings);
  lintText('context', q.context, warnings);
  lintText('question', q.question, warnings);
  lintText('task', q.task, warnings);
  if (typeof q.question === 'string' && !q.question.trim().endsWith('?')) {
    warnings.push('"question" should be phrased as a question ending with "?".');
  }
  return { errors, warnings };
}

// ---------- media ----------

// Check every referenced file exists and fits the limits, before anything is written.
function checkMediaFiles(input, cwd) {
  const errors = [];
  const lists = [['media', input.media], ...input.options.map((o, i) => [`options[${i}].media`, o.media])];
  for (const [where, list] of lists) {
    (list || []).forEach((m, i) => {
      const abs = path.resolve(cwd || process.cwd(), m.path);
      let st;
      try { st = fs.statSync(abs); } catch (_) { return errors.push(`${where}[${i}]: file not found: ${abs}`); }
      if (!st.isFile()) return errors.push(`${where}[${i}]: not a file: ${abs}`);
      if (st.size > MAX_MEDIA_BYTES) errors.push(`${where}[${i}]: ${abs} is ${(st.size / 1048576).toFixed(0)} MB; the limit is ${MAX_MEDIA_BYTES / 1048576} MB.`);
    });
  }
  if (errors.length) throw httpError(400, 'Media files could not be used.', { errors });
}

// Copy files into media/<id>/ and return the stored descriptions.
function copyMedia(list, id, cwd, counter) {
  return (list || []).map((m) => {
    const abs = path.resolve(cwd || process.cwd(), m.path);
    const ext = path.extname(abs).toLowerCase();
    const [kind, mime] = MEDIA_TYPES[ext];
    const safe = path.basename(abs, path.extname(abs)).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'file';
    const file = `${String(++counter.n).padStart(2, '0')}-${safe}${ext}`;
    fs.copyFileSync(abs, path.join(MEDIA_DIR, id, file));
    return {
      file,
      kind,
      mime,
      name: path.basename(abs),
      bytes: fs.statSync(abs).size,
      caption: m.caption ? m.caption.trim() : null,
      alt: m.alt ? m.alt.trim() : null,
    };
  });
}

const MEDIA_FILE_RE = /^\d{2}-[A-Za-z0-9._-]+$/;

// Path and type of a stored media file, for the server. Null if it doesn't exist.
function mediaFile(id, file) {
  filePath(id); // validates the id
  if (!MEDIA_FILE_RE.test(file) || file.includes('..')) return null;
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()];
  const p = path.join(MEDIA_DIR, id, file);
  return type && fs.existsSync(p) ? { path: p, mime: type[1] } : null;
}

// ---------- operations ----------

// Returns { record, warnings, project: { isNew, similar } }.
function create(input, { force = false, cwd } = {}) {
  const { errors, warnings } = validateQuestion(input);
  if (errors.length) throw httpError(400, 'Question failed validation.', { errors, warnings });
  if (warnings.length && !force) {
    throw httpError(422, 'Question may not be self-contained. Fix the warnings, or pass force to submit anyway.', { errors, warnings });
  }
  checkMediaFiles(input, cwd);
  ensureDir();
  const project = canonicalProject(input.project);
  const now = new Date().toISOString();
  const id = newId();
  const hasMedia = (input.media && input.media.length) || input.options.some((o) => o.media && o.media.length);
  const counter = { n: 0 };
  let media = [];
  let optionMedia = input.options.map(() => []);
  if (hasMedia) {
    fs.mkdirSync(path.join(MEDIA_DIR, id), { recursive: true });
    try {
      media = copyMedia(input.media, id, cwd, counter);
      optionMedia = input.options.map((o) => copyMedia(o.media, id, cwd, counter));
    } catch (e) {
      fs.rmSync(path.join(MEDIA_DIR, id), { recursive: true, force: true });
      throw e;
    }
  }
  const record = {
    id,
    format: 1,
    status: 'pending',
    created_at: now,
    updated_at: now,
    priority: input.priority || 'normal',
    project: project.name,
    source_path: cwd ? path.resolve(cwd) : null,
    task: input.task ? input.task.trim() : null,
    title: input.title.trim(),
    context: input.context.trim(),
    question: input.question.trim(),
    media,
    options: input.options.map((o, i) => ({
      key: String(i + 1),
      label: o.label.trim(),
      description: o.description ? o.description.trim() : null,
      recommended: o.recommended === true,
      media: optionMedia[i],
    })),
    multi_select: input.multi_select === true,
    allow_other: input.allow_other !== false,
    answer: null,
    closed_reason: null,
  };
  writeAtomic(filePath(record.id), record);
  return { record, warnings, project: { isNew: project.isNew, similar: project.similar } };
}

function get(id) {
  const rec = readJson(filePath(id));
  if (!rec) throw httpError(404, `No question with id ${id}.`);
  return rec;
}

function list() {
  ensureDir();
  const out = [];
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.json') || !ID_RE.test(f.slice(0, -5))) continue;
    try {
      const rec = readJson(path.join(DIR, f));
      if (rec) out.push(rec);
    } catch (_) { /* skip unreadable file */ }
  }
  return out;
}

function update(id, fn) {
  const rec = get(id);
  fn(rec);
  rec.updated_at = new Date().toISOString();
  writeAtomic(filePath(id), rec);
  return rec;
}

function answer(id, payload) {
  return update(id, (rec) => {
    if (rec.status !== 'pending') throw httpError(409, `Question is ${rec.status}, not pending.`);
    const selected = Array.isArray(payload.selected) ? [...new Set(payload.selected.map(String))] : [];
    const keys = new Set(rec.options.map((o) => o.key));
    for (const k of selected) if (!keys.has(k)) throw httpError(400, `Unknown option key "${k}".`);
    if (!rec.multi_select && selected.length > 1) throw httpError(400, 'This question accepts only one option.');
    const other = typeof payload.other === 'string' && payload.other.trim() ? payload.other.trim() : null;
    if (other && !rec.allow_other) throw httpError(400, 'This question does not accept a free-text answer.');
    if (!selected.length && !other) throw httpError(400, 'Choose an option or write an answer.');
    const note = typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : null;
    rec.status = 'answered';
    rec.answer = {
      selected,
      selected_labels: selected.map((k) => rec.options.find((o) => o.key === k).label),
      other,
      note,
      answered_at: new Date().toISOString(),
    };
  });
}

function close(id, status, reason) {
  return update(id, (rec) => {
    if (rec.status !== 'pending') throw httpError(409, `Question is ${rec.status}, not pending.`);
    rec.status = status;
    rec.closed_reason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
  });
}

function reopen(id) {
  return update(id, (rec) => {
    if (rec.status === 'withdrawn') throw httpError(409, 'The session withdrew this question; it no longer needs an answer.');
    rec.previous_answer = rec.answer || rec.previous_answer || null;
    rec.status = 'pending';
    rec.answer = null;
    rec.closed_reason = null;
  });
}

function remove(id) {
  const p = filePath(id);
  if (!fs.existsSync(p)) throw httpError(404, `No question with id ${id}.`);
  fs.unlinkSync(p);
  fs.rmSync(path.join(MEDIA_DIR, id), { recursive: true, force: true });
}

module.exports = {
  DIR, PRIORITIES, STATUSES, ensureDir, validateQuestion, create, get, list, answer, close, reopen, remove, httpError,
  listProjects, projectKey, mediaFile, MEDIA_TYPES,
};
