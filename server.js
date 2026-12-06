#!/usr/bin/env node
'use strict';
// Prompter UI server: serves the web UI and a small JSON API over the question queue.
// Zero dependencies. Binds to localhost only.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const store = require('./lib/store');

const PORT = Number(process.env.PROMPTER_PORT) || 7337;
const HOST = '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const sseClients = new Set();

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) { reject(store.httpError(413, 'Body too large.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (_) { reject(store.httpError(400, 'Body is not valid JSON.')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, file) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
  const p = path.join(PUBLIC, file);
  if (!p.startsWith(PUBLIC) || !fs.existsSync(p)) return send(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(p).pipe(res);
}

// Media files, with Range support so audio/video can seek. The sandbox CSP stops an SVG
// (or anything else) opened directly in a tab from running scripts against this origin.
function serveMedia(req, res, id, file) {
  const m = store.mediaFile(id, file);
  if (!m) return send(res, 404, { error: 'Not found' });
  const size = fs.statSync(m.path).size;
  const headers = {
    'Content-Type': m.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox; default-src \'none\'; img-src \'self\' data:; style-src \'unsafe-inline\'; media-src \'self\'',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(m.path, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  fs.createReadStream(m.path).pipe(res);
}

async function handle(req, res) {
  // Block DNS-rebinding and cross-site requests: only same-origin localhost traffic.
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, { error: 'Forbidden host.' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveStatic(res, 'index.html');
  if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, dir: store.DIR });

  const mm = p.match(/^\/media\/([^/]+)\/([^/]+)$/);
  if (req.method === 'GET' && mm) return serveMedia(req, res, mm[1], decodeURIComponent(mm[2]));

  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\nevent: hello\ndata: {}\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // POSTs must be JSON, which forces a CORS preflight that cross-site pages can't pass.
  // (DELETE already requires a preflight, and the UI sends it without a body.)
  if (req.method === 'POST' && !(req.headers['content-type'] || '').startsWith('application/json')) {
    return send(res, 415, { error: 'Use Content-Type: application/json.' });
  }

  // Project labels in use (derived from the questions themselves).
  if (p === '/api/projects' && req.method === 'GET') return send(res, 200, { projects: store.listProjects() });

  if (p === '/api/questions') {
    if (req.method === 'GET') return send(res, 200, { dir: store.DIR, questions: store.list() });
    if (req.method === 'POST') {
      const body = await readBody(req);
      const force = url.searchParams.get('force') === '1';
      const { record, warnings, project } = store.create(body, { force });
      return send(res, 201, { question: record, warnings, project });
    }
  }

  const m = p.match(/^\/api\/questions\/([^/]+)(?:\/(answer|skip|reopen|withdraw))?$/);
  if (m) {
    const [, id, action] = m;
    if (!action && req.method === 'GET') return send(res, 200, { question: store.get(id) });
    if (!action && req.method === 'DELETE') { store.remove(id); return send(res, 200, { ok: true }); }
    if (action && req.method === 'POST') {
      const body = await readBody(req);
      let rec;
      if (action === 'answer') rec = store.answer(id, body);
      else if (action === 'skip') rec = store.close(id, 'skipped', null);
      else if (action === 'withdraw') rec = store.close(id, 'withdrawn', body.reason);
      else rec = store.reopen(id);
      return send(res, 200, { question: rec });
    }
  }
  return send(res, 404, { error: 'Not found' });
}

// Push a "change" event to every open UI whenever the queue folder changes.
let pending = null;
function broadcast() {
  clearTimeout(pending);
  pending = setTimeout(() => {
    for (const res of sseClients) res.write('event: change\ndata: {}\n\n');
  }, 120);
}

store.ensureDir();
try {
  fs.watch(store.DIR, broadcast);
} catch (e) {
  console.warn(`fs.watch unavailable (${e.message}); relying on the 15s refresh.`);
}
setInterval(broadcast, 15000); // safety net in case a watch event is missed
setInterval(() => { for (const res of sseClients) res.write(': ping\n\n'); }, 25000);

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    send(res, e.status || 500, { error: e.message, errors: e.errors, warnings: e.warnings });
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use. Prompter may already be running at http://localhost:${PORT}`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Prompter running at ${url}\nQueue folder: ${store.DIR}`);
  if (process.argv.includes('--open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd);
  }
});
