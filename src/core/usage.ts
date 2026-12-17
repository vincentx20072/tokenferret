import fs from 'node:fs';
import path from 'node:path';
import { DIR_MODE, FILE_MODE, tokenferretDir } from './paths.js';

/**
 * Subscription usage, from the only officially supported local source: the JSON that Claude Code
 * pipes to a status line command (`rate_limits.five_hour` / `rate_limits.seven_day`, v2.1.80+).
 * tokenferret never reads credentials or calls private endpoints. When the TokenFerret status line is
 * not installed, usage is reported as unavailable.
 */

export interface LimitWindow {
  usedPct: number;
  resetsAt?: number;
}

export interface UsageSnapshot {
  capturedAt: number;
  sessionId?: string;
  transcriptPath?: string;
  model?: string;
  fiveHour?: LimitWindow;
  sevenDay?: LimitWindow;
  contextWindowSize?: number;
  contextUsedPct?: number;
  costUsd?: number;
  version?: string;
}

export { tokenferretDir };
const latestFile = () => path.join(tokenferretDir(), 'usage-latest.json');
const historyFile = () => path.join(tokenferretDir(), 'usage-history.jsonl');
const sessionFile = (id: string) => path.join(tokenferretDir(), 'sessions', `${id.replace(/[^A-Za-z0-9-]/g, '')}.json`);

type Rec = Record<string, any>;
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function limit(v: Rec | undefined): LimitWindow | undefined {
  const used = n(v?.used_percentage);
  if (used === undefined) return undefined;
  const r = n(v?.resets_at);
  return { usedPct: used, resetsAt: r !== undefined ? (r < 1e12 ? r * 1000 : r) : undefined };
}

/** Extract the fields TokenFerret uses from status line input. Nothing else is retained. */
export function snapshotFromStatusInput(input: Rec, now = Date.now()): UsageSnapshot {
  return {
    capturedAt: now,
    sessionId: typeof input.session_id === 'string' ? input.session_id : undefined,
    transcriptPath: typeof input.transcript_path === 'string' ? input.transcript_path : undefined,
    model: typeof input.model?.id === 'string' ? input.model.id : undefined,
    fiveHour: limit(input.rate_limits?.five_hour),
    sevenDay: limit(input.rate_limits?.seven_day),
    contextWindowSize: n(input.context_window?.context_window_size),
    contextUsedPct: n(input.context_window?.used_percentage),
    costUsd: n(input.cost?.total_cost_usd),
    version: typeof input.version === 'string' ? input.version : undefined,
  };
}

export function saveSnapshot(s: UsageSnapshot): void {
  fs.mkdirSync(path.join(tokenferretDir(), 'sessions'), { recursive: true, mode: DIR_MODE });
  if (s.sessionId) fs.writeFileSync(sessionFile(s.sessionId), JSON.stringify(s), { mode: FILE_MODE });
  if (!s.fiveHour && !s.sevenDay) return;
  const prev = readLatestSnapshot();
  fs.writeFileSync(latestFile(), JSON.stringify(s), { mode: FILE_MODE });
  // Append to history only when a value changes, to keep the file tiny.
  if (!prev || prev.fiveHour?.usedPct !== s.fiveHour?.usedPct || prev.sevenDay?.usedPct !== s.sevenDay?.usedPct) {
    fs.appendFileSync(historyFile(), JSON.stringify({ t: s.capturedAt, h5: s.fiveHour?.usedPct, r5: s.fiveHour?.resetsAt, d7: s.sevenDay?.usedPct, r7: s.sevenDay?.resetsAt }) + '\n', { mode: FILE_MODE });
    try {
      const st = fs.statSync(historyFile());
      if (st.size > 200_000) {
        const lines = fs.readFileSync(historyFile(), 'utf8').trim().split('\n');
        fs.writeFileSync(historyFile(), lines.slice(-1000).join('\n') + '\n', { mode: FILE_MODE });
      }
    } catch {
      /* ignore */
    }
  }
}

export function readLatestSnapshot(): UsageSnapshot | undefined {
  try {
    return JSON.parse(fs.readFileSync(latestFile(), 'utf8')) as UsageSnapshot;
  } catch {
    return undefined;
  }
}

export function readSessionSnapshot(sessionId: string): UsageSnapshot | undefined {
  try {
    return JSON.parse(fs.readFileSync(sessionFile(sessionId), 'utf8')) as UsageSnapshot;
  } catch {
    return undefined;
  }
}

export interface UsageRate {
  pctPerHour: number;
  etaMs: number | null;
  basisMinutes: number;
}

/**
 * Consumption rate within the current 5-hour window, from changes in the reported percentage over
 * the last hour. Estimated; null when there are too few observations.
 */
export function fiveHourRate(now = Date.now()): UsageRate | null {
  let lines: string[];
  try {
    lines = fs.readFileSync(historyFile(), 'utf8').trim().split('\n');
  } catch {
    return null;
  }
  const pts = lines
    .map((l) => {
      try {
        return JSON.parse(l) as { t: number; h5?: number; r5?: number };
      } catch {
        return null;
      }
    })
    .filter((p): p is { t: number; h5: number; r5?: number } => !!p && typeof p.h5 === 'number');
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  const window = pts.filter((p) => p.r5 === last.r5 && p.t >= now - 60 * 60_000);
  if (window.length < 2) return null;
  const first = window[0];
  const minutes = (last.t - first.t) / 60_000;
  if (minutes < 5 || last.h5 <= first.h5) return null;
  const perHour = ((last.h5 - first.h5) / minutes) * 60;
  const etaMs = perHour > 0 ? ((100 - last.h5) / perHour) * 3_600_000 : null;
  return { pctPerHour: perHour, etaMs, basisMinutes: minutes };
}

/** Cached analysis summary for the status line (opportunity count, cost), keyed by session. */
export interface SessionCache {
  sessionId: string;
  computedAt: number;
  transcriptSize: number;
  opportunities: number;
  costUsd: number;
}

const cacheFile = (id: string) => path.join(tokenferretDir(), 'sessions', `${id.replace(/[^A-Za-z0-9-]/g, '')}.analysis.json`);
export function readSessionCache(id: string): SessionCache | undefined {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(id), 'utf8')) as SessionCache;
  } catch {
    return undefined;
  }
}
export function writeSessionCache(c: SessionCache): void {
  try {
    fs.mkdirSync(path.join(tokenferretDir(), 'sessions'), { recursive: true, mode: DIR_MODE });
    fs.writeFileSync(cacheFile(c.sessionId), JSON.stringify(c), { mode: FILE_MODE });
  } catch {
    /* best effort */
  }
}
