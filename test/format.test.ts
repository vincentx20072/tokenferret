import { describe, it, expect } from 'vitest';
import { dateTime, duration, int, pct, tok, usd } from '../src/render/format.js';

describe('format: tok (token counts)', () => {
  it('keeps small values as plain integers', () => {
    expect(tok(0)).toBe('0');
    expect(tok(950)).toBe('950');
  });

  it('uses one decimal for thousands and whole k above 10k', () => {
    expect(tok(1_234)).toBe('1.2k');
    expect(tok(482_650)).toBe('483k');
    expect(tok(999_499)).toBe('999k');
  });

  it('never rounds to "1000k" (regression: 999_500 must render as 1.00M)', () => {
    expect(tok(999_500)).toBe('1.00M');
    expect(tok(999_500)).not.toContain('1000k');
  });

  it('uses two decimals for millions below 10M, then one, then none', () => {
    expect(tok(1_250_000)).toBe('1.25M');
    expect(tok(12_345_678)).toBe('12.3M');
    expect(tok(100_000_000)).toBe('100M');
  });

  it('uses two decimals for billions', () => {
    expect(tok(2_500_000_000)).toBe('2.50B');
  });

  it('handles negative values symmetrically', () => {
    expect(tok(-950)).toBe('-950');
    expect(tok(-1_234)).toBe('-1.2k');
    expect(tok(-482_650)).toBe('-483k');
    expect(tok(-1_250_000)).toBe('-1.25M');
  });
});

describe('format: usd', () => {
  it('returns n/a for null, undefined and non-finite values', () => {
    expect(usd(null)).toBe('n/a');
    expect(usd(undefined)).toBe('n/a');
    expect(usd(NaN)).toBe('n/a');
    expect(usd(Infinity)).toBe('n/a');
  });

  it('chooses precision from magnitude', () => {
    expect(usd(0)).toBe('$0.0000');
    expect(usd(0.005)).toBe('$0.0050');
    expect(usd(0.5)).toBe('$0.500');
    expect(usd(1.5)).toBe('$1.50');
    expect(usd(123.456)).toBe('$123');
  });

  it('honours an explicit digit count', () => {
    expect(usd(1.234, 1)).toBe('$1.2');
  });

  it('prefixes negative amounts with a minus sign before the dollar sign', () => {
    expect(usd(-2.5)).toBe('-$2.50');
  });
});

describe('format: pct', () => {
  it('formats fractions as whole percentages by default', () => {
    expect(pct(0)).toBe('0%');
    expect(pct(0.5)).toBe('50%');
    expect(pct(1.5)).toBe('150%');
  });

  it('honours the digits argument', () => {
    expect(pct(0.1234, 1)).toBe('12.3%');
  });

  it('returns n/a for null, undefined and non-finite values', () => {
    expect(pct(null)).toBe('n/a');
    expect(pct(undefined)).toBe('n/a');
    expect(pct(NaN)).toBe('n/a');
  });
});

describe('format: duration', () => {
  it('returns 0s for zero, negative and non-finite input', () => {
    expect(duration(0)).toBe('0s');
    expect(duration(-5_000)).toBe('0s');
    expect(duration(NaN)).toBe('0s');
    expect(duration(Infinity)).toBe('0s');
  });

  it('shows seconds, then minutes and seconds, hours and minutes, days and hours', () => {
    expect(duration(45_000)).toBe('45s');
    expect(duration(125_000)).toBe('2m 05s');
    expect(duration(3_600_000)).toBe('1h 00m');
    expect(duration(3_720_000)).toBe('1h 02m');
    expect(duration(90_000_000)).toBe('1d 1h');
  });
});

describe('format: int', () => {
  it('rounds and groups thousands with commas', () => {
    expect(int(0)).toBe('0');
    expect(int(1234.5)).toBe('1,235');
    expect(int(1_234_567)).toBe('1,234,567');
  });
});

describe('format: dateTime', () => {
  it('returns n/a for a zero timestamp', () => {
    expect(dateTime(0)).toBe('n/a');
  });

  it('formats local time as YYYY-MM-DD HH:MM', () => {
    expect(dateTime(Date.parse('2026-06-01T10:05:00'))).toMatch(/^2026-06-01 10:05$/);
  });
});
