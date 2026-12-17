import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { tmpDir } from './harness.js';
import {
  snapshotFromStatusInput,
  saveSnapshot,
  readLatestSnapshot,
  fiveHourRate,
  type UsageSnapshot,
} from '../src/core/usage.js';

const MARKER = 'SECRET_MARKER_USAGE_5c2';
let home: string;
let previousHome: string | undefined;

beforeEach(() => {
  home = tmpDir('tl-usage-');
  previousHome = process.env.TOKENFERRET_HOME;
  process.env.TOKENFERRET_HOME = home;
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.TOKENFERRET_HOME;
  else process.env.TOKENFERRET_HOME = previousHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('snapshotFromStatusInput', () => {
  it('converts resets_at from epoch seconds to milliseconds', () => {
    const s = snapshotFromStatusInput({
      rate_limits: { five_hour: { used_percentage: 42, resets_at: 1_800_000_000 } },
    });
    expect(s.fiveHour?.usedPct).toBe(42);
    expect(s.fiveHour?.resetsAt).toBe(1_800_000_000 * 1000);
  });

  it('ignores missing fields without throwing', () => {
    const s = snapshotFromStatusInput({});
    expect(s.fiveHour).toBeUndefined();
    expect(s.sevenDay).toBeUndefined();
    expect(s.contextUsedPct).toBeUndefined();
    expect(s.costUsd).toBeUndefined();
    expect(typeof s.capturedAt).toBe('number');
  });

  it('ignores a rate-limit window that has no used_percentage', () => {
    const s = snapshotFromStatusInput({ rate_limits: { five_hour: { resets_at: 1_800_000_000 } } });
    expect(s.fiveHour).toBeUndefined();
  });

  it('keeps only whitelisted fields and never retains transcript content', () => {
    const s = snapshotFromStatusInput({
      session_id: 'abc-123',
      transcript_path: 'C:/x/abc-123.jsonl',
      model: { id: 'claude-opus-5-5', display_name: 'Opus' },
      version: '2.1.329',
      cost: { total_cost_usd: 1.25, total_lines_added: 9 },
      context_window: { used_percentage: 30, context_window_size: 200000, current_usage: { content: MARKER } },
      messages: [{ content: MARKER }],
      prompt: MARKER,
    });
    const allowed = new Set([
      'capturedAt', 'sessionId', 'transcriptPath', 'model', 'fiveHour', 'sevenDay', 'contextWindowSize',
      'contextUsedPct', 'costUsd', 'version',
    ]);
    for (const k of Object.keys(s)) expect(allowed.has(k), `unexpected key ${k}`).toBe(true);
    expect(JSON.stringify(s)).not.toContain(MARKER);
    expect(s.contextWindowSize).toBe(200000);
    expect(s.costUsd).toBe(1.25);
  });
});

describe('snapshot persistence', () => {
  it('saveSnapshot then readLatestSnapshot round-trips under TOKENFERRET_HOME', () => {
    const snap: UsageSnapshot = {
      capturedAt: 1_780_000_000_000,
      sessionId: 'roundtrip-1',
      model: 'claude-opus-5-5',
      fiveHour: { usedPct: 55, resetsAt: 1_780_010_000_000 },
      contextUsedPct: 12,
    };
    saveSnapshot(snap);
    expect(fs.existsSync(home)).toBe(true);
    expect(readLatestSnapshot()).toEqual(snap);
  });

  it('readLatestSnapshot returns undefined when nothing has been saved', () => {
    expect(readLatestSnapshot()).toBeUndefined();
  });
});

describe('fiveHourRate', () => {
  it('returns null with fewer than two observations', () => {
    const now = Date.now();
    expect(fiveHourRate(now)).toBeNull();
    saveSnapshot({ capturedAt: now - 10 * 60_000, fiveHour: { usedPct: 20, resetsAt: now + 3 * 3_600_000 } });
    expect(fiveHourRate(now)).toBeNull();
  });

  it('returns a positive rate for increasing points in the same window', () => {
    const now = Date.now();
    const resetsAt = now + 3 * 3_600_000;
    saveSnapshot({ capturedAt: now - 30 * 60_000, fiveHour: { usedPct: 10, resetsAt } });
    saveSnapshot({ capturedAt: now - 10 * 60_000, fiveHour: { usedPct: 20, resetsAt } });
    const rate = fiveHourRate(now);
    expect(rate).not.toBeNull();
    expect(rate!.pctPerHour).toBeGreaterThan(0);
    expect(rate!.pctPerHour).toBeCloseTo(30, 0);
    expect(rate!.etaMs).not.toBeNull();
    expect(rate!.etaMs!).toBeGreaterThan(0);
  });
});
