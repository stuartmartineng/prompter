'use strict';
// End-to-end smoke test using a temp queue dir and a spare port.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompter-test-'));
const PORT = '7399';
const env = { ...process.env, PROMPTER_DIR: dir, PROMPTER_PORT: PORT };
const ASK = path.join(__dirname, '..', 'bin', 'ask.js');
const ask = (args, input) => spawnSync(process.execPath, [ASK, ...args], { env, input, encoding: 'utf8' });
const idOf = (r) => r.stdout.match(/QUEUED\s+(q_\S+)/)[1];
const base = `http://127.0.0.1:${PORT}`;
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

const good = {
  project: 'billing-service',
  title: 'Storage for uploaded invoice PDFs',
  task: 'Adding PDF upload to the billing-service admin page',
  context: 'billing-service writes uploads to /tmp, which is wiped on every redeploy. The service runs on AWS ECS with S3 access to acme-billing-exports.',
  question: 'Where should uploaded invoice PDFs be stored?',
  options: [
    { label: 'Existing S3 bucket, new prefix', description: 'No new infra.', recommended: true },
    { label: 'New S3 bucket with Object Lock', description: 'Enforces retention.' },
  ],
  priority: 'blocking',
};

(async () => {
  // validation errors
  let r = ask(['create', '-'], JSON.stringify({ title: 'x', options: [] }));
  assert.strictEqual(r.status, 1, 'invalid question should fail');
  assert.match(r.stderr, /"context" is required/);

  // linter warnings block without --force
  const vague = { ...good, context: 'As discussed above, we need to pick where files go. See the earlier plan for details.', options: [{ label: 'Option 1' }, { label: 'Option 2' }] };
  r = ask(['create', '-'], JSON.stringify(vague));
  assert.strictEqual(r.status, 1, 'backref warnings should block');
  assert.match(r.stderr, /mentioned\/discussed|above\/earlier/);
  assert.match(r.stderr, /numbered item/);

  // projects are labels: missing is an error, a new label is simply accepted
  const { project: _p, ...noProject } = good;
  r = ask(['create', '-'], JSON.stringify(noProject));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /"project" is required/);

  r = ask(['create', '-'], JSON.stringify({ ...good, project: 'Billing Service' }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /in project "Billing Service"/);
  assert.match(r.stdout, /started a new project/);
  const id = idOf(r);

  // same label with different case/punctuation reuses the existing spelling
  r = ask(['create', '-'], JSON.stringify(good)); // "billing-service"
  assert.match(r.stdout, /in project "Billing Service"/);
  assert.doesNotMatch(r.stdout, /started a new project/);
  ask(['withdraw', idOf(r)]);

  // a similar-looking new label is accepted, with a nudge
  r = ask(['create', '-'], JSON.stringify({ ...good, project: 'Billing API' }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Similar existing projects: "Billing Service"/);
  ask(['withdraw', idOf(r)]);

  // sharing one generic word is not "similar"
  ask(['create', '-'], JSON.stringify({ ...good, project: 'Weather app (test)' }));
  r = ask(['create', '-'], JSON.stringify({ ...good, project: 'Recipe site (test)' }));
  assert.match(r.stdout, /started a new project/);
  assert.doesNotMatch(r.stdout, /Similar existing/);
  for (const q of JSON.parse(ask(['list', '--json']).stdout)) if (/test/.test(q.project)) ask(['withdraw', q.id]);

  // media: bad files are refused; good ones are copied into the queue
  const png = path.join(os.tmpdir(), `prompter-test-${process.pid}.png`);
  fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  r = ask(['create', '-'], JSON.stringify({ ...good, media: [{ path: png }, { path: 'missing-clip.mp4' }] }));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /file not found/);
  r = ask(['create', '-'], JSON.stringify({ ...good, media: [{ path: 'setup.exe' }] }));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /unsupported file type/);
  const withMedia = { ...good, media: [{ path: png, caption: 'One pixel' }], options: [{ ...good.options[0], media: [{ path: png }] }, good.options[1]] };
  r = ask(['create', '-'], JSON.stringify(withMedia));
  assert.strictEqual(r.status, 0, r.stderr);
  const mediaId = idOf(r);
  const mrec = JSON.parse(ask(['get', mediaId, '--json']).stdout);
  assert.strictEqual(mrec.media[0].kind, 'image');
  assert.strictEqual(mrec.options[0].media[0].file, `02-${path.basename(png, '.png')}.png`);
  assert.ok(fs.existsSync(path.join(dir, 'media', mediaId, mrec.media[0].file)));
  fs.unlinkSync(png); // the queue keeps its own copy

  r = ask(['projects']);
  assert.match(r.stdout, /"Billing Service"\s+\(2 pending, 3 total\)/);
  assert.match(r.stdout, /"Billing API"/);

  // server
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, stdio: 'pipe' });
  await new Promise((res) => server.stdout.once('data', res));
  try {
    const list = await (await fetch(`${base}/api/questions`)).json();
    assert.strictEqual(list.questions.length, 6);

    // media serving: full file, byte ranges, no path traversal, removed with the question
    const murl = `${base}/media/${mediaId}/${encodeURIComponent(mrec.media[0].file)}`;
    let mr = await fetch(murl);
    assert.strictEqual(mr.status, 200);
    assert.strictEqual(mr.headers.get('content-type'), 'image/png');
    assert.match(mr.headers.get('content-security-policy'), /sandbox/);
    mr = await fetch(murl, { headers: { Range: 'bytes=0-3' } });
    assert.strictEqual(mr.status, 206);
    assert.strictEqual((await mr.arrayBuffer()).byteLength, 4);
    assert.strictEqual((await fetch(`${base}/media/${mediaId}/..%2F..%2Fsecret.png`)).status, 404);
    assert.strictEqual((await fetch(`${base}/api/questions/${mediaId}`, { method: 'DELETE' })).status, 200);
    assert.ok(!fs.existsSync(path.join(dir, 'media', mediaId)));
    assert.strictEqual((await (await fetch(`${base}/api/projects`)).json()).projects.length, 4);
    assert.strictEqual((await fetch(`${base}/`)).status, 200);
    assert.strictEqual((await fetch(`${base}/api/questions/${id}/answer`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415, 'non-JSON POST must be refused');

    // background waiter, then answer through the API
    const waiter = spawn(process.execPath, [ASK, 'wait', id, '--timeout', '20'], { env });
    let out = '';
    waiter.stdout.on('data', (d) => { out += d; });
    const done = new Promise((res) => waiter.on('exit', res));
    let a = await post(`/api/questions/${id}/answer`, { selected: ['1', '2'] });
    assert.strictEqual(a.status, 400, 'single-select should reject two options');
    a = await post(`/api/questions/${id}/answer`, { selected: ['2'], note: 'Use the s3-locked Terraform module.' });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    const code = await done;
    assert.strictEqual(code, 0);
    assert.match(out, /Selected: 2. New S3 bucket with Object Lock/);
    assert.match(out, /Note from user: Use the s3-locked/);

    // reopen + skip + withdraw
    assert.strictEqual((await post(`/api/questions/${id}/reopen`, {})).body.question.status, 'pending');
    assert.strictEqual((await post(`/api/questions/${id}/skip`, {})).body.question.status, 'skipped');
    r = ask(['wait', id]);
    assert.match(r.stdout, /Proceed with your own best judgment/);
    r = ask(['wait', id]);
    assert.strictEqual(r.status, 2);
    r = ask(['create', '-'], JSON.stringify(good));
    r = ask(['withdraw', idOf(r), 'no longer needed']);
    assert.match(r.stdout, /WITHDRAWN/);

    // API create with warnings → 422, force → 201
    a = await post('/api/questions', vague);
    assert.strictEqual(a.status, 422);
    a = await fetch(`${base}/api/questions?force=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(vague) });
    assert.strictEqual(a.status, 201);
    console.log('All smoke tests passed.');
  } finally {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
