#!/usr/bin/env node
// Token Ferret local dashboard: the server for prototype Option 3.
//
// Serves a read-only dashboard on 127.0.0.1 only. Every number comes from the shared analytics engine
// (prototypes/shared/engine.mjs), which reads local Claude Code transcripts and writes nothing. The
// server is locked down because it exposes private local data:
//   - bound to 127.0.0.1, with a fresh random secret token per start (exchanged for an HttpOnly cookie)
//   - Host and Origin checks against DNS rebinding and cross-site requests
//   - GET and HEAD only, a fixed allow-list of files, and a strict Content-Security-Policy
//   - errors are JSON or plain text with the engine's message only, never a stack or a file path
//   - exits on its own after a period with no requests and no open event streams
//
// Usage: node prototypes/option3-dashboard/server.mjs [--port <n>] [--simulate] [--open]
//                                                     [--idle-minutes <n>] [--cwd <dir>]

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyse, listSessions, pooled } from '../shared/engine.mjs';
import { buildModel, planUsage, providerUsage } from '../shared/report-model.mjs';
import { hubForReport } from '../shared/usage-hub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const ASSETS_DIR = path.resolve(HERE, '..', 'assets');

const TAGLINE = 'No token left unturned.';
const STATES = ['idle', 'searching', 'success', 'error'];
const ID_PATTERN = /^[0-9a-zA-Z-]{4,64}$/;

const CACHE_MS = 10_000; // a finished session analysis is reused for this long
const SESSION_LIMIT = 40; // sessions offered by /api/sessions
const POOL_SIZES = [5, 10, 25]; // sessions pooled by /api/pooled; any other n is read as 10
const ITEM_LIMIT = 40; // attribution items sent per session analysis
const SERIES_LIMIT = 400; // points sent per time series
const POLL_MS = 3_000; // real mode: how often the newest transcript is checked for changes
const SIM_CHANGE_MS = 45_000; // simulated mode: a fake "session changed" while a stream is open
const PING_MS = 20_000; // keep-alive comment for each event stream

// Sent with every response, including errors. The CSP allows only same-origin scripts, styles and
// connections, and nothing can frame the page.
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
});

// The only files the server will ever read, keyed by the exact request path. Nothing is joined onto
// a path taken from the request, so traversal such as /assets/strips/../manifest.json is simply a 404.
const FILES = new Map([
  ['/', path.join(PUBLIC_DIR, 'index.html')],
  ['/app.js', path.join(PUBLIC_DIR, 'app.js')],
  ['/styles.css', path.join(PUBLIC_DIR, 'styles.css')],
  ['/ferret.js', path.join(PUBLIC_DIR, 'ferret.js')],
  ['/assets/manifest.json', path.join(ASSETS_DIR, 'manifest.json')],
  ...STATES.map((s) => [`/assets/strips/${s}.png`, path.join(ASSETS_DIR, 'strips', `${s}.png`)]),
]);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const LINK_PAGE = 'Open the link printed in the terminal to use the Token Ferret dashboard.\n';

/** Thrown for bad command-line input. */
export class UsageError extends Error {}

/** Constant-time string comparison (timingSafeEqual needs equal-length buffers). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Keeps at most SERIES_LIMIT evenly spaced points, always including the first and last. */
function sampleEvenly(arr) {
  if (!Array.isArray(arr) || arr.length <= SERIES_LIMIT) return arr;
  const out = new Array(SERIES_LIMIT);
  for (let i = 0; i < SERIES_LIMIT; i++) {
    out[i] = arr[Math.round((i * (arr.length - 1)) / (SERIES_LIMIT - 1))];
  }
  return out;
}

/** Runs at most `max` tasks at once; the rest wait in order. */
function limiter(max) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= max || !waiting.length) return;
    running++;
    const { task, resolve, reject } = waiting.shift();
    task().then(resolve, reject).finally(() => {
      running--;
      next();
    });
  };
  return (task) => new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    next();
  });
}
const gate = limiter(2); // session analyses at once, however many ids are asked for

/** Shrinks an analysis result for the browser. Shallow copies only: the engine's objects are untouched. */
function thinResult(result) {
  const a = result.analytics;
  if (!a) return result;
  const analytics = { ...a };
  if (Array.isArray(a.items)) analytics.items = a.items.slice(0, ITEM_LIMIT);
  if (a.context) {
    // The engine buckets a long series (up to 60 points, each the peak of its stretch of requests) but
    // keeps one time per request: give each bucket the time of its last request, then sample both alike.
    const s = a.context.series ?? [];
    let t = a.context.seriesTimes ?? [];
    if (s.length && t.length > s.length) {
      const size = t.length / s.length;
      t = s.map((_, i) => t[Math.max(Math.floor((i + 1) * size), Math.floor(i * size) + 1) - 1]);
    }
    analytics.context = { ...a.context, series: sampleEvenly(s), seriesTimes: sampleEvenly(t) };
  }
  if (a.cache) analytics.cache = { ...a.cache, hitSeries: sampleEvenly(a.cache.hitSeries) };
  return { ...result, analytics };
}

/** Maps an engine error code to an HTTP status. */
function statusFor(err) {
  switch (err?.code) {
    case 'NOT_BUILT':
      return 503;
    case 'NO_SESSION':
      return 404;
    case 'EMPTY':
      return 422;
    default:
      return 500;
  }
}

/** The message a client may see: the engine's own message for coded errors, nothing else. */
function publicMessage(err) {
  return err?.code ? String(err.message) : 'Something went wrong. See the terminal for details.';
}

function summaryLabel(s) {
  const cost = s.cost == null ? 'no pricing data' : `$${s.cost.toFixed(2)}`;
  const hits = s.cacheHit == null ? 'no cache data' : `${Math.round(s.cacheHit * 100)}% cache hits`;
  return `${cost} · ${hits}`;
}

/** Builds one dashboard server. Nothing runs until start(); stop() (or the idle timer) ends it. */
export function createDashboard({ port = 0, simulate = false, cwd = process.cwd(), idleMinutes = 30, log = () => {}, onStop = () => {} } = {}) {
  const token = randomBytes(24).toString('base64url');
  const startedAt = Date.now();
  const idleMs = idleMinutes * 60_000;

  const server = createServer((req, res) => {
    dispatch(req, res).catch((err) => {
      log(`Request failed: ${err?.message ?? err}`);
      if (!res.headersSent) text(req, res, 500, 'Something went wrong. See the terminal for details.');
      else res.end();
    });
  });

  const clients = new Set(); // open /api/events responses
  const sessionCache = new Map(); // session id -> { promise, done, at }
  const pooledCache = new Map(); // pool size -> { promise }, kept until a session changes
  let lastActivity = Date.now();
  let watchArmed = false; // set by the first /api/session?id=latest in real mode
  let watchTimer = null;
  let lastMtime; // newest transcript mtime seen by the poller; undefined until the baseline is taken
  let polling = false;
  let idleTimer = null;
  let stopping = null;
  let boundPort = null;

  // ---- events -------------------------------------------------------------------------------

  function broadcast(event, data) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(chunk);
  }

  function activity(state, label) {
    broadcast('activity', { state, label });
  }

  function openEvents(req, res) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': keep-alive\n\n'), PING_MS);
    startWatch();
    // res 'close' is the reliable signal that the client went away (req 'close' can fire early on GET).
    res.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
      lastActivity = Date.now();
      if (clients.size === 0) stopWatch();
    });
  }

  // ---- analysis -----------------------------------------------------------------------------

  /**
   * Plan usage for the report's Usage section: Claude's limits (status line), the other tools' limits
   * and the usage hub (every tool, today / 7 days / 30 days). Kept for a minute; never throws.
   */
  let usageCache = null;
  function usageNow() {
    if (usageCache && Date.now() - usageCache.at < 60000) return usageCache.promise;
    const promise = Promise.all([
      providerUsage({ simulate }).catch(() => []),
      hubForReport({ simulate }).catch(() => null),
    ]).then(([providers, hub]) => ({ ...planUsage(Date.now(), { simulate }), providers, hub }));
    usageCache = { at: Date.now(), promise };
    return promise;
  }

  /** Analyses one session ('latest' or an id), sharing in-flight work and caching for CACHE_MS. */
  function analysisFor(id) {
    const cached = sessionCache.get(id);
    if (cached && (!cached.done || Date.now() - cached.at < CACHE_MS)) return cached.promise;

    // At most two different sessions are analysed at once (gate); a request past that waits its turn.
    const entry = { done: false, at: 0, promise: null };
    const label = id === 'latest' ? 'Reading your latest session…' : `Reading session ${id.slice(0, 8)}…`;
    activity('searching', label);
    entry.promise = gate(() => analyse({ sessionId: id === 'latest' ? undefined : id, cwd, simulate })).then(
      async (result) => {
        const model = buildModel(result, await usageNow());
        entry.done = true;
        entry.at = Date.now();
        activity('success', summaryLabel(result.summary));
        // The model is built from the full result; the browser gets the thinned copy plus the model.
        return { ...thinResult(result), model };
      },
      (err) => {
        if (sessionCache.get(id) === entry) sessionCache.delete(id);
        activity('error', publicMessage(err));
        throw err;
      },
    );
    sessionCache.set(id, entry);
    return entry.promise;
  }

  /** The model for the last n sessions pooled together, computed once and kept until a session changes. */
  function pooledFor(n) {
    if (pooledCache.has(n)) return pooledCache.get(n).promise;
    const entry = { promise: null };
    pooledCache.set(n, entry);
    activity('searching', `Pooling your last ${n} sessions…`);
    entry.promise = gate(() => pooled({
      limit: n,
      simulate,
      onProgress: (done, total) => broadcast('pooled-progress', { done, total, limit: n }),
    })).then(
      async (results) => {
        if (!results.length) {
          const err = new Error('No readable sessions to pool yet.');
          err.code = 'EMPTY';
          throw err;
        }
        const model = buildModel(results, await usageNow());
        activity('success', `Pooled ${results.length} sessions`);
        return model;
      },
      (err) => {
        if (pooledCache.get(n) === entry) pooledCache.delete(n);
        activity('error', publicMessage(err));
        throw err;
      },
    );
    return entry.promise;
  }

  function onSessionChanged(sessionId) {
    sessionCache.clear();
    pooledCache.clear();
    broadcast('session-changed', { sessionId });
  }

  // ---- change watching ----------------------------------------------------------------------

  /** Polls the newest session's mtime (real mode). The first poll only sets the baseline. */
  async function pollLatest() {
    if (polling || stopping) return;
    polling = true;
    try {
      const [latest] = await listSessions({ limit: 1 });
      if (!latest) return;
      if (lastMtime !== undefined && latest.mtimeMs !== lastMtime) onSessionChanged(latest.sessionId);
      lastMtime = latest.mtimeMs;
    } catch (err) {
      log(`Change check skipped: ${publicMessage(err)}`); // a failed read is not a change
    } finally {
      polling = false;
    }
  }

  async function simulatedChange() {
    const [s] = await listSessions({ limit: 1, simulate: true });
    onSessionChanged(s?.sessionId ?? 'simulated');
  }

  /** Runs only while at least one event stream is open. */
  function startWatch() {
    if (watchTimer || stopping || clients.size === 0) return;
    if (simulate) {
      watchTimer = setInterval(() => simulatedChange(), SIM_CHANGE_MS);
    } else if (watchArmed) {
      lastMtime = undefined;
      pollLatest(); // baseline
      watchTimer = setInterval(() => pollLatest(), POLL_MS);
    }
  }

  function stopWatch() {
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = null;
  }

  // ---- HTTP ---------------------------------------------------------------------------------

  /** Sends a response with the security headers. HEAD gets the headers only. */
  function send(req, res, status, headers, body) {
    const h = { ...SECURITY_HEADERS, ...headers };
    if (body !== undefined) h['Content-Length'] = Buffer.byteLength(body);
    res.writeHead(status, h);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function text(req, res, status, message) {
    send(req, res, status, { 'Content-Type': 'text/plain; charset=utf-8' }, message);
  }

  function json(req, res, status, value) {
    send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(value));
  }

  /** Runs an API call and sends its result, or an error as { error: message }. */
  async function apiCall(req, res, work) {
    try {
      json(req, res, 200, await work());
    } catch (err) {
      if (!err?.code) log(`Unexpected error: ${err?.message ?? err}`);
      json(req, res, statusFor(err), { error: publicMessage(err) });
    }
  }

  function hasValidCookie(header) {
    const m = /(?:^|;\s*)tf=([^;]*)/.exec(header ?? '');
    return safeEqual(m ? m[1] : '', token);
  }

  async function serveFile(req, res, rawPath, file) {
    let body;
    try {
      body = await readFile(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      if (rawPath === '/') return text(req, res, 503, 'The dashboard page is not installed in this build yet.');
      return text(req, res, 404, 'Not found.');
    }
    const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream';
    send(req, res, 200, { 'Content-Type': type }, body);
  }

  async function apiRoute(req, res, rawPath, query) {
    switch (rawPath) {
      case '/api/meta':
        return json(req, res, 200, {
          mode: simulate ? 'simulated' : 'real',
          tagline: TAGLINE,
          startedAt: new Date(startedAt).toISOString(),
        });
      case '/api/sessions':
        return apiCall(req, res, () => listSessions({ limit: SESSION_LIMIT, simulate }));
      case '/api/session': {
        const id = query.get('id');
        if (id === null || (id !== 'latest' && !ID_PATTERN.test(id))) {
          return json(req, res, 400, { error: 'Invalid session id.' });
        }
        if (id === 'latest' && !simulate) {
          watchArmed = true;
          startWatch();
        }
        return apiCall(req, res, () => analysisFor(id));
      }
      case '/api/pooled': {
        const requested = Number(query.get('n'));
        const n = POOL_SIZES.includes(requested) ? requested : 10;
        return apiCall(req, res, async () => ({ source: simulate ? 'simulated' : 'real', model: await pooledFor(n) }));
      }
      default:
        return json(req, res, 404, { error: 'Not found.' });
    }
  }

  async function dispatch(req, res) {
    lastActivity = Date.now();

    // 1. DNS rebinding: the Host header must name this server exactly.
    const host = req.headers.host;
    if (host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}`) {
      return text(req, res, 421, 'Misdirected request.');
    }

    // 2. Cross-site requests: an Origin header, if sent, must be this server.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://127.0.0.1:${boundPort}` && origin !== `http://localhost:${boundPort}`) {
      return text(req, res, 403, 'Forbidden origin.');
    }

    // 3. Read-only.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(req, res, 405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed.');
    }

    // Route on the raw path so that nothing is normalised into a different allowed path.
    const rawPath = req.url.split('?')[0];
    let query;
    try {
      query = new URL(req.url, 'http://127.0.0.1').searchParams;
    } catch {
      return text(req, res, 400, 'Bad request.');
    }

    // 4. Authentication: the token link sets the cookie; everything else needs the cookie.
    if (rawPath === '/' && query.has('t')) {
      if (!safeEqual(query.get('t'), token)) return text(req, res, 401, LINK_PAGE);
      return send(req, res, 303, {
        Location: '/',
        'Set-Cookie': `tf=${token}; HttpOnly; SameSite=Strict; Path=/`,
      });
    }
    if (!hasValidCookie(req.headers.cookie)) return text(req, res, 401, LINK_PAGE);

    // 5. Routes.
    if (rawPath === '/api/events') {
      if (req.method !== 'GET') return send(req, res, 405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed.');
      return openEvents(req, res);
    }
    if (rawPath.startsWith('/api/')) return apiRoute(req, res, rawPath, query);
    const file = FILES.get(rawPath);
    if (file) return serveFile(req, res, rawPath, file);
    return text(req, res, 404, 'Not found.');
  }

  // ---- lifecycle ----------------------------------------------------------------------------

  /** Stops listening, ends event streams and timers. Safe to call more than once. */
  function stop(reason) {
    if (stopping) return stopping;
    stopping = new Promise((resolve) => {
      if (idleTimer) clearInterval(idleTimer);
      stopWatch();
      for (const res of clients) res.end();
      clients.clear();
      server.close(() => resolve());
      server.closeAllConnections();
    }).then(() => onStop(reason));
    return stopping;
  }

  /** Starts listening on 127.0.0.1. Resolves { port, url } where url carries the secret token. */
  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        boundPort = server.address().port;
        // The idle check runs unref'd so it never keeps the process alive by itself.
        idleTimer = setInterval(() => {
          if (clients.size === 0 && Date.now() - lastActivity >= idleMs) {
            stop(`Stopped: no activity for ${idleMinutes} minutes.`);
          }
        }, Math.min(30_000, idleMs));
        idleTimer.unref();
        resolve({ port: boundPort, url: `http://127.0.0.1:${boundPort}/?t=${token}` });
      });
    });
  }

  return { start, stop, token };
}

/** Parses the command line. Throws UsageError for anything unexpected. */
export function parseArgs(argv) {
  const opts = { port: 0, simulate: false, open: false, idleMinutes: 30, cwd: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value.`);
      return v;
    };
    switch (flag) {
      case '--port': {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError('--port must be a whole number from 0 to 65535.');
        opts.port = n;
        break;
      }
      case '--idle-minutes': {
        const n = Number(value());
        if (!(n > 0)) throw new UsageError('--idle-minutes must be a positive number.');
        opts.idleMinutes = n;
        break;
      }
      case '--cwd': {
        const dir = path.resolve(value());
        try {
          if (!statSync(dir).isDirectory()) throw new Error();
        } catch {
          throw new UsageError('--cwd must be an existing folder.');
        }
        opts.cwd = dir;
        break;
      }
      case '--simulate':
        opts.simulate = true;
        break;
      case '--open':
        opts.open = true;
        break;
      default:
        throw new UsageError(`Unknown option ${flag}.`);
    }
  }
  return opts;
}

/** Opens the dashboard in the default browser. Failures are ignored: the URL is printed anyway. */
export function openBrowser(url) {
  const options = { windowsHide: true };
  const ignore = () => {};
  if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', url], options, ignore);
  else if (process.platform === 'darwin') execFile('open', [url], options, ignore);
  else execFile('xdg-open', [url], options, ignore);
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    console.error('Usage: node server.mjs [--port <n>] [--simulate] [--open] [--idle-minutes <n>] [--cwd <dir>]');
    process.exit(2);
  }

  let exitWith = null;
  const dashboard = createDashboard({
    port: opts.port,
    simulate: opts.simulate,
    cwd: opts.cwd,
    idleMinutes: opts.idleMinutes,
    log: (m) => console.error(m),
    onStop: (reason) => {
      exitWith = reason;
      console.log(reason);
      process.exit(0);
    },
  });

  let started;
  try {
    started = await dashboard.start();
  } catch (err) {
    console.error(err.code === 'EADDRINUSE' ? 'That port is already in use. Try another with --port.' : 'Could not start the dashboard server.');
    process.exit(1);
  }

  console.log(`Token Ferret dashboard: ${started.url}`);
  console.log('Local only. Press Ctrl+C to stop.');
  if (opts.simulate) console.log('SIMULATED DATA');
  if (opts.open) openBrowser(started.url);

  const shutdown = () => {
    if (!exitWith) dashboard.stop('Stopped.');
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

// Run only when executed directly, so the module can be imported without starting a server.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2));
}
