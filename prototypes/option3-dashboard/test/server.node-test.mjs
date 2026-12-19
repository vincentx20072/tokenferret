// Tests for the Option 3 dashboard server. They run the real CLI as a child process in simulated mode,
// so no transcripts are read and nothing needs to be built.
// Run: node --test prototypes/option3-dashboard/test/

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const URL_LINE = /Token Ferret dashboard: http:\/\/127\.0\.0\.1:(\d+)\/\?t=([A-Za-z0-9_-]+)/;

let child;
let port;
let token;
let cookie;

/** Starts the server and resolves once it has printed its URL line. */
function startChild() {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [SERVER, '--simulate', '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stderr.resume();
    let out = '';
    const timer = setTimeout(() => reject(new Error('server did not print its URL in time')), 15_000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const m = URL_LINE.exec(out);
      if (m) {
        clearTimeout(timer);
        port = Number(m[1]);
        token = m[2];
        cookie = `tf=${token}`;
        resolve(out);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with code ${code}`));
    });
  });
}

/** A plain HTTP request to the server. Host defaults to the correct value; tests override it when needed. */
function request({ method = 'GET', path: p = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const authed = (extra = {}) => ({ Cookie: cookie, ...extra });

before(async () => {
  await startChild();
});

after(() => {
  if (child && child.exitCode === null) child.kill();
});

test('refuses requests without the cookie', async () => {
  const res = await request({ path: '/api/meta' });
  assert.equal(res.status, 401);
  assert.match(res.headers['content-type'], /^text\/plain/);
  assert.match(res.body, /link printed in the terminal/);
});

test('refuses a wrong token in the link', async () => {
  const res = await request({ path: '/?t=wrong' });
  assert.equal(res.status, 401);
});

test('exchanges the right token for an HttpOnly SameSite=Strict cookie and redirects', async () => {
  const res = await request({ path: `/?t=${token}` });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/');
  const setCookie = [].concat(res.headers['set-cookie'] ?? []).join('; ');
  assert.match(setCookie, new RegExp(`tf=${token}`));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Path=\//);
});

test('serves the meta endpoint with the cookie', async () => {
  const res = await request({ path: '/api/meta', headers: authed() });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^application\/json/);
  const meta = JSON.parse(res.body);
  assert.equal(meta.mode, 'simulated');
  assert.equal(meta.tagline, 'No token left unturned.');
});

test('analyses the latest session and trims the attribution items', async () => {
  const res = await request({ path: '/api/session?id=latest', headers: authed() });
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.source, 'simulated');
  assert.ok(Array.isArray(body.analytics.items));
  assert.ok(body.analytics.items.length <= 40);
  assert.ok(body.analytics.context.series.length <= 400);
  assert.equal(body.analytics.context.series.length, body.analytics.context.seriesTimes.length);
});

test('includes a one-session model with sections in the session response', async () => {
  const res = await request({ path: '/api/session?id=latest', headers: authed() });
  const body = JSON.parse(res.body);
  assert.equal(body.model.scope, 'session');
  assert.equal(body.model.sessions, 1);
  assert.ok(Array.isArray(body.model.sections));
  assert.ok(body.model.sections.length > 0);
  assert.ok(Array.isArray(body.model.findings));
});

test('lists sessions with the cookie', async () => {
  const sessions = await request({ path: '/api/sessions', headers: authed() });
  assert.equal(sessions.status, 200);
  assert.ok(Array.isArray(JSON.parse(sessions.body)));
});

test('no longer serves the removed history endpoint', async () => {
  const res = await request({ path: '/api/history', headers: authed() });
  assert.equal(res.status, 404);
});

test('pools the last n sessions into a model', async () => {
  const res = await request({ path: '/api/pooled?n=5', headers: authed() });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^application\/json/);
  const body = JSON.parse(res.body);
  assert.equal(body.source, 'simulated');
  assert.equal(body.model.scope, 'pooled');
  assert.equal(body.model.sessions, 5);
  assert.ok(Array.isArray(body.model.sections));
  assert.ok(body.model.sections.length > 0);
});

test('pooled falls back to 10 sessions for an invalid n', async () => {
  for (const q of ['n=7', 'n=abc', '']) {
    const res = await request({ path: `/api/pooled?${q}`, headers: authed() });
    assert.equal(res.status, 200, q);
    assert.equal(JSON.parse(res.body).model.sessions, 10, q);
  }
});

test('pooled requires the cookie', async () => {
  const res = await request({ path: '/api/pooled?n=10' });
  assert.equal(res.status, 401);
});

test('rejects malformed session ids', async () => {
  const res = await request({ path: '/api/session?id=../x', headers: authed() });
  assert.equal(res.status, 400);
});

test('rejects a Host header naming another site', async () => {
  const res = await request({ path: '/api/meta', headers: authed({ Host: `evil.com:${port}` }) });
  assert.equal(res.status, 421);
});

test('rejects a cross-site Origin', async () => {
  const res = await request({ path: '/api/meta', headers: authed({ Origin: 'http://evil.com' }) });
  assert.equal(res.status, 403);
});

test('allows only GET and HEAD', async () => {
  const res = await request({ method: 'POST', path: '/api/meta', headers: authed() });
  assert.equal(res.status, 405);
  assert.match(res.headers.allow, /GET/);
});

test('serves the state strip images', async () => {
  const res = await request({ path: '/assets/strips/idle.png', headers: authed() });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'image/png');
});

test('does not serve paths outside the allow-list', async () => {
  const traversal = await request({ path: '/assets/strips/../manifest.json', headers: authed() });
  assert.equal(traversal.status, 404);
  const frames = await request({ path: '/assets/frames/idle-0.png', headers: authed() });
  assert.equal(frames.status, 404);
});

test('sends the security headers on every response', async () => {
  const responses = await Promise.all([
    request({ path: '/api/meta' }),
    request({ path: `/?t=${token}` }),
    request({ path: '/api/meta', headers: authed() }),
    request({ path: '/api/meta', headers: authed({ Host: `evil.com:${port}` }) }),
    request({ path: '/api/meta', headers: authed({ Origin: 'http://evil.com' }) }),
    request({ method: 'POST', path: '/api/meta', headers: authed() }),
    request({ path: '/nope', headers: authed() }),
  ]);
  for (const res of responses) {
    assert.match(res.headers['content-security-policy'], /default-src 'none'/, `status ${res.status}`);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
  }
});

test('streams an activity event after an analysis starts', async () => {
  const stream = await new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/events', headers: { Host: `127.0.0.1:${port}`, Cookie: cookie } },
      (res) => resolve({ req, res }),
    );
    req.on('error', reject);
  });
  assert.equal(stream.res.statusCode, 200);
  assert.match(stream.res.headers['content-type'], /^text\/event-stream/);

  let received = '';
  const gotActivity = new Promise((resolve) => {
    stream.res.on('data', (c) => {
      received += c;
      if (received.includes('event: activity')) resolve(received);
    });
  });

  // A session id no other test uses, so this analysis is always new and emits its own events.
  const probe = await request({ path: '/api/session?id=probe1234', headers: authed() });
  assert.equal(probe.status, 200);

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('no activity event')), 5_000);
  });
  const text = await Promise.race([gotActivity, timeout]);
  clearTimeout(timer);
  stream.req.destroy();
  assert.match(text, /event: activity\ndata: \{"state":"searching"/);
});
