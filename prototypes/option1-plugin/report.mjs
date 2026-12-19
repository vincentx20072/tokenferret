#!/usr/bin/env node
// PROTOTYPE (Option 1): the Token Ferret report, for a terminal or for the Claude Code mod.
// Reuses the production analytics engine through prototypes/shared/engine.mjs. No model calls.
//
//   node prototypes/option1-plugin/report.mjs [--optimise] [--last <n>] [--simulate] [--fail]
//        [--session <id>] [--cwd <project>] [--json] [--plain] [--width <n>] [--no-companion]
//
//   --optimise   every finding in full (evidence, why, what to try, trade-offs) instead of the overview
//   --last <n>   pool the last n sessions (all projects) into one report
//   --json       one JSON object { ok, model, markdown, summary } or { ok: false, error } (for the mod)
//   --plain      no colour
//   --no-companion   don't bring the ferret popup up (it comes up by itself on Windows otherwise; it is
//                    also off with TOKENFERRET_COMPANION=off). Its card shows the summary: spend, the
//                    plan bars, what was wasted and the top fix.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { analyse, pooled } from '../shared/engine.mjs';
import { buildModel, planUsage, providerUsage, toMarkdown } from '../shared/report-model.mjs';
import { renderReport } from '../shared/render-terminal.mjs';
import { hubForReport } from '../shared/usage-hub.mjs';
import { money, tokens } from '../shared/format.mjs';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const value = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const colour = !flag('plain') && !flag('json') && process.stdout.isTTY && !process.env.NO_COLOR;

/** The companion's one line: spend, waste, and how much of the 5-hour limit is left. */
export function companionLine(model) {
  const t = Object.fromEntries(model.tiles.map((x) => [x.label, x.value]));
  const left = model.usage?.available && model.usage.fiveHour ? `${model.usage.fiveHour.left} of 5h left` : null;
  return [t.spent, t.wasted ? `${t.wasted} wasted` : null, left].filter(Boolean).join(' · ');
}

/** The popup's summary card: what this cost, the limits, what was wasted, the top fix. */
export function summaryCard(model) {
  const bars = [];
  const u = model.usage ?? {};
  if (u.available && u.fiveHour) bars.push({ pct: u.fiveHour.pct * 100, label: 'Claude · 5-hour limit', right: u.fiveHour.reset ? 'reset' : `${u.fiveHour.left} left${u.fiveHour.resetsIn ? ` · resets in ${u.fiveHour.resetsIn}` : ''}` });
  if (u.available && u.sevenDay) bars.push({ pct: u.sevenDay.pct * 100, label: 'Claude · weekly', right: `${u.sevenDay.left} left` });
  // With no Claude reading, the closest other limit to running out takes its place.
  for (const pv of u.providers ?? []) {
    if (bars.length >= 2) break;
    const w = [pv.weekly, pv.fiveHour].filter((x) => x && !x.reset).sort((a, b) => b.pct - a.pct)[0];
    if (w) bars.push({ pct: w.pct * 100, label: `${pv.name} · ${w === pv.weekly ? 'weekly' : '5-hour'}`, right: `${w.left} left` });
  }
  const t = Object.fromEntries(model.tiles.map((x) => [x.label, x.value]));
  const lines = [
    `${t.spent} ${model.scope === 'pooled' ? 'over these sessions' : 'this session'}${model.waste?.cost >= 0.01 ? ` · ${t.wasted} wasted` : ''}`,
    model.findings[0] ? `Top fix: ${model.findings[0].title}` : 'Nothing to fix. A tidy session.',
  ];
  if (!bars.length) lines.push('Plan limits: turn on the status line (launcher 1g)');
  const n = model.findings.length;
  return { title: `${model.demo ? 'Demo: ' : ''}${n ? `Sniffed out ${n} thing${n === 1 ? '' : 's'} to fix` : 'All clear'}`, bars, lines };
}

async function startCompanion() {
  if (flag('no-companion')) return null;
  try {
    const { Companion, companionEnabled } = await import('../option4-companion/companion.mjs');
    return companionEnabled() ? await Companion.start() : null;
  } catch {
    return null; // the report never waits on the companion
  }
}

async function main() {
  const companion = await startCompanion();
  const kind = flag('optimise') || flag('optimize') ? 'optimise' : 'analytics';
  try {
    const simulate = flag('simulate');
    const last = Number(value('last'));
    let model;
    let summary = null;
    if (last > 1) {
      const [results, providers, hub] = await Promise.all([pooled({ limit: last, simulate }), providerUsage({ simulate }), hubForReport({ simulate }).catch(() => null)]);
      if (!results.length) throw new Error('No sessions with requests were found.');
      model = buildModel(results, { ...planUsage(Date.now(), { simulate }), providers, hub });
    } else {
      const [result, providers, hub] = await Promise.all([
        analyse({ sessionId: value('session'), cwd: value('cwd') ?? process.cwd(), simulate, fail: flag('fail'), delayMs: simulate ? 1200 : 0 }),
        providerUsage({ simulate }),
        hubForReport({ simulate }).catch(() => null),
      ]);
      model = buildModel(result, { ...planUsage(Date.now(), { simulate }), providers, hub });
      summary = result.summary;
    }
    companion?.success(summaryCard(model));
    if (flag('json')) {
      process.stdout.write(JSON.stringify({ ok: true, kind, model, markdown: toMarkdown(model, kind), summary, line: companionLine(model) }));
    } else {
      const width = Number(value('width') ?? process.stdout.columns ?? 100);
      process.stdout.write(`${renderReport(model, { kind, width, colour }).join('\n')}\n`);
    }
  } catch (err) {
    const message = err.code === 'NOT_BUILT' ? 'TokenFerret is not built yet: run npm run build.' : err.message;
    companion?.error(message);
    if (flag('json')) process.stdout.write(JSON.stringify({ ok: false, error: message }));
    else process.stdout.write(`${colour ? '\x1b[38;2;220;90;80m??\x1b[39m' : '??'} ${message}\n`);
    process.exitCode = 1;
  }
}


const isMain = (() => {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
})();
if (isMain) main();
