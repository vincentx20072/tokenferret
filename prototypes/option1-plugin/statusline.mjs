#!/usr/bin/env node
// PROTOTYPE (Option 1): a Token Ferret status line for Claude Code, usage first.
//
// Claude Code runs this after each update and pipes a JSON description of the session to stdin; the
// first line printed becomes the status line. It never calls a model and adds no tokens.
//
//   ⦿ Ferret │ usage 5h ▰▰▰▱▱▱▱▱ 41% · resets in 2h 10m · week 12% │ pace +14%/h, lasts to reset │ spend $8.51 session · $23.40 today
//
//   usage    the plan's 5-hour limit (and the weekly one, when reported), with the time to the reset.
//            Before the first reply of a session Claude Code sends no limits, so the last saved reading
//            is shown with its age. With nothing saved yet it says "usage after your first reply".
//   pace     how fast the 5-hour limit is going: "lasts to reset", or when it would run out at this rate.
//   spend    this session's API-equivalent cost, and today's across the sessions this line has seen.
//   context  appears only once the context window is 80% full.
//   codex    when another tool's plan limit is at least half used, the one closest to running out joins
//            the usage part ("· codex wk 99%"), read from Codex's own session logs (cached for a minute).
//
// The plan-usage reading is also saved where the production status line saves it
// (~/.tokenferret/usage-latest.json and usage-history.jsonl), so the reports can show plan usage
// and pace. Everything stays on this computer.
//
// Try it:   node prototypes/option1-plugin/statusline.mjs --demo
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GOLD = '\x1b[38;2;232;170;40m';
const GREEN = '\x1b[38;2;123;196;127m';
const AMBER = '\x1b[38;2;230;160;70m';
const RED = '\x1b[38;2;220;90;80m';
const DIM = '\x1b[2m';
const OFF = '\x1b[0m';
const SEP = `${DIM} │ ${OFF}`;
const STATE_DIR = path.join(os.tmpdir(), 'token-ferret-statusline');

const usageLib = await import(new URL('../../dist/core/usage.js', import.meta.url).href).catch(() => null);

const readStdin = () => {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
};

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const money = (n) => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`);
const meter = (r, width = 8) => {
  const full = Math.max(0, Math.min(width, Math.round(r * width)));
  return '▰'.repeat(full) + '▱'.repeat(width - full);
};
const toneFor = (used) => (used >= 0.85 ? RED : used >= 0.6 ? AMBER : GOLD);
/** Plain units: "45m", "2h 10m", "2h", "3d 4h". */
const span = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 1440) {
    const h = Math.floor((m % 1440) / 60);
    return h ? `${Math.floor(m / 1440)}d ${h}h` : `${Math.floor(m / 1440)}d`;
  }
  if (m >= 60) {
    const mm = m % 60;
    return mm ? `${Math.floor(m / 60)}h ${mm}m` : `${Math.floor(m / 60)}h`;
  }
  return `${m}m`;
};
const resetMs = (w) => {
  const r = pct(w?.resets_at);
  return r === undefined ? null : r < 1e12 ? r * 1000 : r;
};

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Today's spend across the sessions this status line has seen (each session's latest cost). */
function spendToday(sessionId, cost, now) {
  const d = new Date(now);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const file = path.join(STATE_DIR, `spend-${day}.json`);
  let costs = {};
  try {
    costs = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /* first session today */
  }
  if (sessionId && typeof cost === 'number' && costs[sessionId] !== cost) {
    costs[sessionId] = cost;
    try {
      atomicWrite(file, JSON.stringify(costs));
    } catch {
      /* the line still prints */
    }
  }
  return Object.values(costs).reduce((x, v) => x + (typeof v === 'number' ? v : 0), 0);
}

/**
 * The usage reading to show. Live limits from stdin come first; otherwise the last saved snapshot.
 * kind: 'live' | 'snapshot' (has a reading, maybe old) | 'reset' (saved window has ended) | 'none'.
 */
function readUsage(inp, now, snapshot) {
  const five = inp.rate_limits?.five_hour;
  const live = pct(five?.used_percentage);
  if (live !== undefined) {
    return {
      kind: 'live',
      used: live,
      weekUsed: pct(inp.rate_limits?.seven_day?.used_percentage),
      resetAt: resetMs(five),
      ago: null,
    };
  }
  const f5 = snapshot?.fiveHour;
  if (!f5 || typeof f5.usedPct !== 'number') return { kind: 'none' };
  const resetAt = pct(f5.resetsAt) ?? null;
  if (resetAt !== null && resetAt <= now) return { kind: 'reset' };
  const captured = pct(snapshot.capturedAt);
  return {
    kind: 'snapshot',
    used: f5.usedPct,
    weekUsed: pct(snapshot.sevenDay?.usedPct),
    resetAt,
    ago: captured === undefined ? null : now - captured,
  };
}

function usageSegment(u, now) {
  const f = u.used / 100;
  const bits = [`5h ${toneFor(f)}${meter(f)}${OFF} ${Math.round(u.used)}%`];
  if (u.resetAt !== null) bits.push(`${DIM}resets in${OFF} ${span(u.resetAt - now)}`);
  if (u.weekUsed !== undefined) bits.push(`week ${toneFor(u.weekUsed / 100)}${Math.round(u.weekUsed)}%${OFF}`);
  if (u.ago !== null) bits.push(`${DIM}${u.ago < 60000 ? 'just now' : `${span(u.ago)} ago`}${OFF}`);
  return `${DIM}usage${OFF} ${bits.join(` ${DIM}·${OFF} `)}`;
}

function paceSegment(rate, resetAt, now) {
  const perHour = pct(rate?.pctPerHour);
  if (perHour === undefined) return `${DIM}pace –${OFF}`;
  const rateText = `+${perHour < 10 ? perHour.toFixed(1) : Math.round(perHour)}%/h`;
  const eta = pct(rate.etaMs);
  if (eta === undefined || (resetAt !== null && eta >= resetAt - now)) {
    return `${DIM}pace${OFF} ${GREEN}${rateText}, lasts to reset${OFF}`;
  }
  return `${DIM}pace${OFF} ${eta < 30 * 60000 ? RED : AMBER}${rateText}, limit in ${span(eta)}${OFF}`;
}

function build(input, now, o) {
  const inp = input && typeof input === 'object' ? input : {};
  const parts = [`${GOLD}⦿${OFF} Ferret`];
  const snapshot = o.snapshot !== undefined ? o.snapshot : (usageLib?.readLatestSnapshot?.() ?? null);

  // usage
  const u = readUsage(inp, now, snapshot);
  if (u.kind === 'none') parts.push(`${DIM}usage after your first reply${OFF}`);
  else if (u.kind === 'reset') parts.push(`${DIM}usage${OFF} 5h 0% ${DIM}·${OFF} reset since last reading`);
  else parts.push(usageSegment(u, now));
  const other = (o.others ?? []).filter((x) => x.usedPct >= 50).sort((a, b) => b.usedPct - a.usedPct)[0];
  if (other) parts[parts.length - 1] += ` ${DIM}·${OFF} ${toneFor(other.usedPct / 100)}${other.name} ${other.window} ${Math.round(other.usedPct)}%${OFF}`;

  // pace: only meaningful while the 5-hour window is open
  const windowOpen = u.kind === 'live' || u.kind === 'snapshot' ? u.resetAt === null || u.resetAt > now : false;
  let rate = null;
  if (windowOpen) rate = o.rate !== undefined ? o.rate : (usageLib?.fiveHourRate?.(now) ?? null);
  parts.push(windowOpen ? paceSegment(rate, u.resetAt, now) : `${DIM}pace –${OFF}`);

  // spend
  const cost = pct(inp.cost?.total_cost_usd);
  if (cost === undefined) {
    parts.push(`${DIM}spend –${OFF}`);
  } else {
    const today = o.today ?? spendToday(inp.session_id, cost, now);
    parts.push(
      `${DIM}spend${OFF} ${GOLD}${money(cost)}${OFF} ${DIM}session${OFF}` +
        (today > cost + 0.005 ? ` ${DIM}·${OFF} ${GOLD}${money(today)}${OFF} ${DIM}today${OFF}` : ''),
    );
  }

  // context, only when it is about to matter
  const ctx = pct(inp.context_window?.used_percentage);
  if (ctx !== undefined && ctx >= 80) parts.push(`${ctx >= 90 ? RED : AMBER}context ${Math.round(ctx)}%${OFF}`);

  return parts.join(SEP);
}

/** One status line. Never throws: if anything goes wrong, the three parts are still shown. */
export function line(input, now = Date.now(), overrides = {}) {
  try {
    return build(input, now, overrides ?? {});
  } catch {
    return `${GOLD}⦿${OFF} Ferret${SEP}${DIM}usage after your first reply${OFF}${SEP}${DIM}pace –${OFF}${SEP}${DIM}spend –${OFF}`;
  }
}

function demo() {
  const now = Date.now();
  const at = (min) => (now + min * 60000) / 1000;
  const normal = {
    cost: { total_cost_usd: 8.51 },
    context_window: { used_percentage: 40 },
    rate_limits: { five_hour: { used_percentage: 41, resets_at: at(130) }, seven_day: { used_percentage: 12 } },
  };
  const hot = {
    cost: { total_cost_usd: 8.51 },
    context_window: { used_percentage: 91 },
    rate_limits: { five_hour: { used_percentage: 78, resets_at: at(170) }, seven_day: { used_percentage: 64 } },
  };
  const bare = { cost: { total_cost_usd: 8.51 }, context_window: { used_percentage: 40 } };
  process.stdout.write(
    `${line(normal, now, { today: 23.4, snapshot: null, rate: { pctPerHour: 14, etaMs: 4 * 3600000 }, others: [{ name: 'codex', window: 'wk', usedPct: 99 }] })}  ${DIM}(demo)${OFF}\n`,
  );
  process.stdout.write(
    `${line(hot, now, { today: 23.4, snapshot: null, rate: { pctPerHour: 30, etaMs: 44 * 60000 } })}  ${DIM}(demo: running hot)${OFF}\n`,
  );
  process.stdout.write(
    `${line(bare, now, { today: 8.51, snapshot: null, rate: null })}  ${DIM}(demo: no limits yet)${OFF}\n`,
  );
}

/** Other tools' plan limits, newest reading first; cached for a minute so the line stays quick. */
async function otherLimits(now) {
  const cache = path.join(STATE_DIR, 'other-limits.json');
  try {
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    if (now - c.at < 60000) return c.others;
  } catch {
    /* read them fresh */
  }
  const others = [];
  try {
    const { latestCodexLimits } = await import(new URL('../shared/providers/codex.mjs', import.meta.url).href);
    const l = await latestCodexLimits({ now });
    for (const [w, label] of [[l?.weekly, 'wk'], [l?.fiveHour, '5h']]) {
      if (w && !w.reset && typeof w.usedPct === 'number') others.push({ name: 'codex', window: label, usedPct: w.usedPct });
    }
  } catch {
    /* no Codex, no marker */
  }
  try {
    atomicWrite(cache, JSON.stringify({ at: now, others }));
  } catch {
    /* next time */
  }
  return others;
}

async function main() {
  let input = {};
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    /* print what we can */
  }
  try {
    if (usageLib && (input?.rate_limits?.five_hour || input?.rate_limits?.seven_day)) {
      usageLib.saveSnapshot(usageLib.snapshotFromStatusInput(input));
    }
  } catch {
    /* the line still prints */
  }
  const now = Date.now();
  const others = await Promise.race([otherLimits(now), new Promise((r) => setTimeout(() => r([]), 500).unref())]);
  process.stdout.write(`${line(input, now, { others })}\n`);
}

// Run only as the script itself, so tests can import `line` without reading stdin.
const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  if (process.argv.includes('--demo')) demo();
  else main();
}
