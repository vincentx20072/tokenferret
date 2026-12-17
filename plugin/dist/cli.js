#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeCodeAdapter as adapter } from './adapters/adapter.js';
import { analyseSession } from './core/analyze.js';
import { recommend } from './optimise/engine.js';
import { fiveHourRate, readLatestSnapshot, readSessionCache, readSessionSnapshot, saveSnapshot, snapshotFromStatusInput, tokenferretDir, writeSessionCache, } from './core/usage.js';
import { setColor, c, visible } from './render/ansi.js';
import { renderAnalytics, renderHistory, renderOptimise, renderSessions, toExport, } from './render/reports.js';
import { duration, usd } from './render/format.js';
import { commandForHook } from './command.js';
import { MascotPlayer, mascotDuration, mascotEnv, mascotStill, mascotText } from './mascot/player.js';
import { MASCOT_STATES, mascotAnimation } from './mascot/sprite.js';
import { VERSION, PARSER_VERSION } from './version.js';
const HELP = `
${c.bold('tokenferret')} — the token profiler for AI coding agents  ${c.gray('v' + VERSION)}

${c.bold('Usage')}
  tokenferret [command] [options]

${c.bold('Commands')}
  analytics            Full session report: tokens, cost, context, attribution,
                       hotspots, cache and subscription usage (default)
  optimise             Evidence-based optimisation recommendations
  history              Historical analytics across sessions (stored locally)
  export               Export analytics (--format json|csv)
  sessions             List recent sessions
  setup                Print installation instructions (changes nothing)
  statusline           Status line command for Claude Code (reads JSON on stdin)
  hook                 Claude Code hook entry (used by the plugin)
  purge                Delete all TokenFerret data (~/.tokenferret)
  mascot [state]       Meet Token Ferret: idle, searching, success, error

${c.bold('Options')}
  -s, --session <id>   Session id (prefix allowed). Default: latest for this directory
  --transcript <path>  Analyse a specific transcript file
  --cwd <dir>          Directory whose sessions to analyse (default: current)
  --project <name>     Filter history by encoded project directory name
  --period <p>         history: day | week | month (default: day)
  --limit <n>          Rows to show
  --json               Machine-readable JSON output
  --format <f>         export format: json (default) | csv
  --items              export: include per-item attribution (labels only, no content)
  -o, --out <file>     export: write to a file
  --plain, --no-color  Disable colours (and the mascot)
  --no-mascot          Keep Token Ferret out of the terminal
  --wrap <command>     statusline: run an existing status line command and append
  -h, --help           Show help
  --version            Show version

Aliases: optimize, opt (optimise); stats, overview (analytics)
Inside Claude Code (plugin): /analytics and /optimise (or /tokenferret:analytics, /tokenferret:optimise)
`;
function parseArgs(argv) {
    const o = { _: [], cwd: process.cwd(), json: false, period: 'day', format: 'json', items: false, yes: false, plain: false, mascot: true };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => {
            const v = argv[++i];
            if (v === undefined)
                throw new Error(`Missing value for ${a}`);
            return v;
        };
        switch (a) {
            case '-s':
            case '--session':
                o.session = next();
                break;
            case '--transcript':
                o.transcript = next();
                break;
            case '--cwd':
                o.cwd = path.resolve(next());
                break;
            case '--project':
                o.project = next();
                break;
            case '--json':
                o.json = true;
                break;
            case '--period': {
                const p = next();
                if (!['day', 'week', 'month'].includes(p))
                    throw new Error(`--period must be day, week or month`);
                o.period = p;
                break;
            }
            case '--limit': {
                const n = Number(next());
                if (!Number.isInteger(n) || n < 1)
                    throw new Error('--limit must be a positive whole number');
                o.limit = n;
                break;
            }
            case '--format': {
                const f = next().toLowerCase();
                if (f !== 'json' && f !== 'csv')
                    throw new Error('--format must be json or csv');
                o.format = f;
                break;
            }
            case '--items':
                o.items = true;
                break;
            case '-o':
            case '--out':
                o.out = next();
                break;
            case '--wrap':
                o.wrap = next();
                break;
            case '--yes':
            case '-y':
                o.yes = true;
                break;
            case '--plain':
            case '--no-color':
                o.plain = true;
                break;
            case '--no-mascot':
                o.mascot = false;
                break;
            case '-h':
            case '--help':
                o._.unshift('help');
                break;
            case '--version':
                o._.unshift('version');
                break;
            default:
                if (a.startsWith('-'))
                    throw new Error(`Unknown option ${a}. Run tokenferret --help.`);
                o._.push(a);
        }
    }
    return o;
}
const NO_REQUESTS = 'No model requests recorded in this session yet — nothing to analyse.';
async function load(o) {
    const ferret = mascotFor(o).start('searching');
    try {
        const loaded = await loadSession(o);
        await ferret.finish('success');
        return loaded;
    }
    catch (e) {
        ferret.stop();
        throw e;
    }
}
/** Token Ferret on stderr, when the terminal and options allow it. */
function mascotFor(o) {
    return new MascotPlayer(process.stderr, mascotEnv(process.stderr, o.mascot && !o.plain && !o.json));
}
async function loadSession(o) {
    const ref = adapter.resolveSession({ sessionId: o.session, transcriptPath: o.transcript, cwd: o.cwd });
    if (!ref && o.transcript)
        throw new Error(fs.existsSync(o.transcript) ? NO_REQUESTS : `Transcript not found: ${o.transcript}`);
    if (!ref) {
        throw new Error(o.session
            ? `No unique session matches "${o.session}". Run \`tokenferret sessions\` to list sessions.`
            : 'No Claude Code sessions found. Transcripts are expected under ~/.claude/projects (or $CLAUDE_CONFIG_DIR/projects).');
    }
    const model = await adapter.parse(ref);
    if (model.requests.length === 0) {
        // A file full of lines that are not JSON is unreadable, not empty.
        if (model.malformedLines > 0)
            throw new Error(`Transcript unreadable (${model.malformedLines} malformed ${model.malformedLines === 1 ? 'line' : 'lines'}, no model requests).`);
        throw new Error(NO_REQUESTS);
    }
    const snapshot = readSessionSnapshot(ref.sessionId);
    const a = analyseSession(model, { contextWindowHint: snapshot?.contextWindowSize });
    const recs = recommendFor(a, model.cwd ?? o.cwd);
    writeSessionCache({
        sessionId: ref.sessionId,
        computedAt: Date.now(),
        transcriptSize: ref.size,
        opportunities: recs.length,
        costUsd: a.cost.total,
    });
    return { ref, a, recs, snapshot };
}
/**
 * Recommendations for an analysed session. Every surface (reports, history, status line) goes
 * through here so they always agree; the environment scan is cached per project directory.
 */
const envCache = new Map();
function recommendFor(a, cwd) {
    let env = envCache.get(cwd);
    if (!env)
        envCache.set(cwd, (env = adapter.detectEnvironment(cwd)));
    return recommend({ a, env });
}
function emit(o, text, json) {
    if (o.json)
        process.stdout.write(JSON.stringify(json, null, 2) + '\n');
    else
        process.stdout.write(text + '\n');
}
async function readStdin() {
    if (process.stdin.isTTY)
        return '';
    const chunks = [];
    for await (const ch of process.stdin)
        chunks.push(ch);
    return Buffer.concat(chunks).toString('utf8');
}
/** Lazily load storage (node:sqlite) with its ExperimentalWarning silenced. */
async function storage() {
    const orig = process.emitWarning;
    process.emitWarning = ((w, ...rest) => {
        const msg = typeof w === 'string' ? w : w?.message;
        if (/SQLite/i.test(msg ?? ''))
            return;
        return orig.call(process, w, ...rest);
    });
    const db = await import('./storage/db.js');
    const history = await import('./storage/history.js');
    return { ...db, ...history };
}
async function cmdHistory(o) {
    const s = await storage();
    const db = s.openDb();
    try {
        const sessions = adapter.listSessions();
        let ingested = 0;
        let skipped = 0;
        const ferret = mascotFor(o).start('searching');
        const tty = process.stderr.isTTY && !o.json && !ferret.enabled;
        for (const [i, ref] of sessions.entries()) {
            if (!s.needsIngest(db, ref, PARSER_VERSION)) {
                skipped++;
                continue;
            }
            ferret.setCaption(c.gray(`Ingesting ${i + 1}/${sessions.length}…`));
            if (tty)
                process.stderr.write(`\r ${c.gray(`Ingesting ${i + 1}/${sessions.length}…`)}`);
            try {
                const model = await adapter.parse(ref);
                if (model.requests.length === 0) {
                    skipped++;
                    continue;
                }
                const a = analyseSession(model);
                const recs = recommendFor(a, model.cwd ?? o.cwd);
                s.upsertSession(db, ref, model.requests, a, recs.map((r) => ({ ruleId: r.id, title: r.title, priority: r.priority, confidence: r.confidence })), PARSER_VERSION);
                ingested++;
            }
            catch (e) {
                process.stderr.write(`${tty ? '\n' : ''} ${c.yellow('Skipped ' + ref.sessionId.slice(0, 8) + ': ' + e.message)}\n`);
            }
        }
        if (tty)
            process.stderr.write('\r' + ' '.repeat(40) + '\r');
        await ferret.finish(ingested ? 'success' : undefined);
        const limit = o.limit ?? (o.period === 'day' ? 14 : o.period === 'week' ? 8 : 6);
        const data = {
            periods: s.queryPeriods(db, o.period, { limit, project: o.project }),
            projects: s.queryByProject(db),
            models: s.queryByModel(db),
            top: s.topSessions(db, 5, o.project),
            categories: s.categoryTotals(db, o.project),
            recurring: s.recurringFindings(db),
            trend: s.trend(db, o.period === 'month' ? 'month' : 'week', 8),
            ingested,
            skipped,
            periodKind: o.period === 'day' ? 'daily' : o.period === 'week' ? 'weekly' : 'monthly',
        };
        emit(o, renderHistory(data), data);
    }
    finally {
        db.close();
    }
}
function csvExport(a) {
    const rows = [['category', 'introduced_tokens', 'current_tokens', 'cumulative_tokens', 'cache_read', 'cache_write', 'uncached', 'attributed_cost_usd']];
    for (const [k, v] of Object.entries(a.attribution.categories)) {
        if (!v.items && !v.cumulative)
            continue;
        rows.push([k, v.introduced, v.current, v.cumulative, v.cacheRead, v.cacheWrite, v.uncached, v.cost.toFixed(6)].map((x) => (typeof x === 'number' ? String(Math.round(x)) : x)));
    }
    return rows.map((r) => r.join(',')).join('\n');
}
async function runReport(cmd, o) {
    // Returns text for hook usage; prints for CLI usage.
    if (cmd === 'history') {
        await cmdHistory(o);
        return '';
    }
    const L = await load(o);
    const { a, recs } = L;
    switch (cmd) {
        case 'analytics': {
            const usage = L.snapshot?.fiveHour ? L.snapshot : readLatestSnapshot();
            const rate = fiveHourRate();
            return o.json ? JSON.stringify(toExport(a, recs, { version: VERSION, usage, rate }), null, 2) : renderAnalytics(a, recs, usage, rate);
        }
        case 'optimise':
            return o.json ? JSON.stringify({ recommendations: recs.map(({ score, ...r }) => r) }, null, 2) : renderOptimise(a, recs);
        case 'export': {
            const body = o.format === 'csv' ? csvExport(a) : JSON.stringify(toExport(a, recs, { version: VERSION, items: o.items }), null, 2);
            if (o.out) {
                fs.writeFileSync(o.out, body);
                return `Exported ${o.format.toUpperCase()} to ${o.out}`;
            }
            return body;
        }
        default:
            throw new Error(`Unknown command "${cmd}". Run tokenferret --help.`);
    }
}
const ALIASES = { optimize: 'optimise', opt: 'optimise', stats: 'analytics', overview: 'analytics' };
/**
 * UserPromptExpansion and UserPromptSubmit hooks: answer TokenFerret's /analytics and /optimise
 * locally and block the prompt, so no model request is made (src/command.ts decides which prompts
 * are TokenFerret's). Returns the hook JSON output, or '' to let the prompt through untouched.
 */
export async function handleHook(input, command = commandForHook(input)) {
    if (!command)
        return ''; // let every other prompt and command through untouched
    setColor(false);
    // Exactly two commands; anything typed after a namespaced command is ignored.
    const o = parseArgs([]);
    o.mascot = false;
    o.cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
    if (typeof input.transcript_path === 'string' && input.transcript_path)
        o.transcript = input.transcript_path;
    else if (typeof input.session_id === 'string' && input.session_id)
        o.session = input.session_id;
    let reason;
    try {
        // Never fall back to "the latest session somewhere": a hook always reports the session it came from.
        if (!o.transcript && !o.session)
            throw new Error('Claude Code did not say which session this is.');
        // Claude Code creates the transcript with the first response, so a missing file means a new session.
        if (o.transcript && !fs.existsSync(o.transcript))
            throw new Error(NO_REQUESTS);
        reason = await runReport(command, o);
    }
    catch (e) {
        reason = `TokenFerret could not analyse this session: ${e.message}`;
    }
    // The report is plain text whatever FORCE_COLOR says: Claude Code shows the reason verbatim.
    reason = visible(reason);
    if (input.hook_event_name === 'UserPromptExpansion')
        return JSON.stringify({ decision: 'block', reason });
    return JSON.stringify({ decision: 'block', reason, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } });
}
/** Status line: capture official rate-limit data and print a compact segment. Never calls a model. */
async function cmdStatusline(o) {
    const raw = await readStdin();
    let input = {};
    try {
        input = JSON.parse(raw || '{}');
    }
    catch {
        /* ignore */
    }
    let prefix = '';
    if (o.wrap) {
        const r = spawnSync(o.wrap, { input: raw, shell: true, encoding: 'utf8', timeout: 5000 });
        prefix = (r.stdout ?? '').trimEnd();
    }
    const snap = snapshotFromStatusInput(input);
    try {
        saveSnapshot(snap);
    }
    catch {
        /* never break the status line */
    }
    const parts = [c.cyan('tokenferret')];
    if (snap.contextUsedPct !== undefined)
        parts.push(`${Math.round(snap.contextUsedPct)}% ctx`);
    const sid = snap.sessionId;
    let cache = sid ? readSessionCache(sid) : undefined;
    // Refresh the opportunity count at most every 2 minutes, and only for modest transcripts.
    if (sid && snap.transcriptPath) {
        try {
            const size = fs.statSync(snap.transcriptPath).size;
            const stale = !cache || (Date.now() - cache.computedAt > 120_000 && cache.transcriptSize !== size);
            if (stale && size < 15_000_000) {
                const ref = adapter.resolveSession({ transcriptPath: snap.transcriptPath });
                if (ref) {
                    const model = await adapter.parse(ref);
                    const a = analyseSession(model, { contextWindowHint: snap.contextWindowSize });
                    const recs = recommendFor(a, model.cwd ?? process.cwd());
                    cache = { sessionId: sid, computedAt: Date.now(), transcriptSize: size, opportunities: recs.length, costUsd: a.cost.total };
                    writeSessionCache(cache);
                }
            }
        }
        catch {
            /* fall back to cached values */
        }
    }
    if (snap.fiveHour) {
        parts.push(`${Math.round(snap.fiveHour.usedPct)}% usage`);
        if (snap.fiveHour.resetsAt)
            parts.push(`Reset ${duration(snap.fiveHour.resetsAt - Date.now()).replace(/\s/g, '')}`);
    }
    else {
        const cost = cache?.costUsd ?? snap.costUsd;
        if (cost !== undefined)
            parts.push(`${usd(cost)} equiv`);
    }
    if (cache && cache.opportunities > 0)
        parts.push(`${cache.opportunities} optimisation${cache.opportunities === 1 ? '' : 's'}`);
    const line = parts.join(c.gray(' | '));
    process.stdout.write((prefix ? prefix + c.gray(' | ') : '') + line + '\n');
}
/** `tokenferret mascot [state]`: meet Token Ferret. Animates until Ctrl+C on an interactive colour terminal. */
async function cmdMascot(o) {
    const requested = o._[1]?.toLowerCase();
    if (requested && !MASCOT_STATES.includes(requested)) {
        throw new Error(`Unknown mascot state "${requested}". Choose one of: ${MASCOT_STATES.join(', ')}.`);
    }
    const states = requested ? [requested] : [...MASCOT_STATES];
    const env = mascotEnv(process.stdout, o.mascot && !o.plain);
    if (!env.enabled) {
        process.stdout.write('Animated Token Ferret needs an interactive colour terminal.\n');
        for (const s of states)
            process.stdout.write(mascotText[s] + '\n');
        return;
    }
    process.stdout.write(c.gray(' Token Ferret · No token left unturned.') + '\n');
    if (env.reducedMotion) {
        for (const s of states)
            process.stdout.write(mascotStill(s, env.depth, undefined, 1, process.stdout).join('\n') + `\n ${c.bold(s)}\n`);
        return;
    }
    process.stdout.write(c.gray(' Ctrl+C to stop') + '\n');
    const player = new MascotPlayer(process.stdout, env, 0);
    let i = 0;
    let next;
    const show = () => {
        const s = states[i++ % states.length];
        player.stop();
        player.start(s);
        player.setCaption(c.bold(s));
        // Whole loops of at least 3 s; success plays once and then rests in idle for a moment.
        const pass = mascotDuration(s);
        if (states.length > 1)
            next = setTimeout(show, mascotAnimation(s).loop ? Math.ceil(3000 / pass) * pass : pass + 1500);
    };
    show();
    // A referenced timer keeps the process alive (the player's own timers are unref'd).
    const keepAlive = setInterval(() => { }, 60_000);
    await new Promise((resolve) => process.once('SIGINT', () => {
        clearTimeout(next);
        clearInterval(keepAlive);
        player.stop();
        resolve();
    }));
}
function cmdSetup() {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const lines = [
        c.bold('tokenferret setup') + c.gray(' — nothing is changed automatically.'),
        '',
        c.bold('1. Claude Code commands (/analytics, /optimise)'),
        '   In Claude Code run:',
        `     /plugin marketplace add ${root}`,
        '     /plugin install tokenferret@tokenferret',
        '   Commands answer locally via Claude Code hooks: no model request.',
        '   The hooks run `node`, so Node.js 22.13+ must be on the PATH Claude Code starts with.',
        '',
        c.bold('2. Optional status line (also enables subscription usage capture)'),
        '   Add to ~/.claude/settings.json:',
        '     "statusLine": { "type": "command", "command": "tokenferret statusline" }',
        '   Already have one? Keep it and append tokenferret:',
        '     "command": "tokenferret statusline --wrap \\"<your existing command>\\""',
        '',
        c.bold('3. Standalone CLI'),
        '   tokenferret analytics | optimise | history | export',
        '',
        c.gray(`Data directory: ${tokenferretDir()} (delete with: tokenferret purge --yes)`),
    ];
    process.stdout.write(lines.join('\n') + '\n');
}
function cmdPurge(o) {
    const dir = tokenferretDir();
    if (!o.yes) {
        process.stdout.write(`This deletes ${dir} (history database, usage snapshots, exports).\nRun again with --yes to confirm. Claude Code transcripts are never touched.\n`);
        return;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    process.stdout.write(`Deleted ${dir}\n`);
}
async function main() {
    const argv = process.argv.slice(2);
    // Hook and status line must be fast and never throw.
    if (argv[0] === 'hook') {
        try {
            const out = await handleHook(JSON.parse((await readStdin()) || '{}'));
            if (out)
                process.stdout.write(out);
        }
        catch {
            /* never break the prompt */
        }
        return;
    }
    const o = parseArgs(argv);
    if (o.plain || o.json)
        setColor(false);
    try {
        await run(o);
    }
    catch (e) {
        // A confused head tilt above the error, on interactive terminals only.
        const env = mascotEnv(process.stderr, o.mascot && !o.plain && !o.json);
        if (env.enabled)
            process.stderr.write(mascotStill('error', env.depth, undefined, 1, process.stderr).join('\n') + '\n');
        throw e;
    }
}
async function run(o) {
    let cmd = (o._[0] ?? 'analytics').toLowerCase();
    cmd = ALIASES[cmd] ?? cmd;
    switch (cmd) {
        case 'help': {
            const env = mascotEnv(process.stdout, o.mascot && !o.plain);
            if (env.enabled)
                process.stdout.write('\n' + mascotStill('idle', env.depth, undefined, 1, process.stdout).join('\n') + '\n');
            process.stdout.write(HELP + '\n');
            return;
        }
        case 'mascot':
            return cmdMascot(o);
        case 'version':
            process.stdout.write(VERSION + '\n');
            return;
        case 'statusline':
            return cmdStatusline(o);
        case 'setup':
            return cmdSetup();
        case 'purge':
            return cmdPurge(o);
        case 'sessions': {
            const list = adapter.listSessions().slice(0, o.limit ?? 15);
            emit(o, renderSessions(list), list.map(({ sessionId, project, mtimeMs, size }) => ({ sessionId, project, lastActive: new Date(mtimeMs).toISOString(), size })));
            return;
        }
        case 'history':
            return cmdHistory(o);
        default: {
            const text = await runReport(cmd, o);
            if (text)
                process.stdout.write(text + '\n');
        }
    }
}
function isEntry() {
    try {
        return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    }
    catch {
        return false;
    }
}
if (isEntry()) {
    main().catch((e) => {
        process.stderr.write(`${c.red('tokenferret:')} ${e.message}\n`);
        process.exitCode = 1;
    });
}
