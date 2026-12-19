// Number formatting shared by the prototypes, so every interface says the same thing the same way.

export const money = (v) => (v == null ? 'n/a' : v >= 100 ? `$${v.toFixed(0)}` : v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(3)}`);

export function tokens(n) {
  if (n == null) return 'n/a';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export const pct = (r, digits = 0) => (r == null ? 'n/a' : `${(r * 100).toFixed(digits)}%`);

export function duration(ms) {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** One line for bubbles, notifications and status lines. */
export function headline(s) {
  const parts = [money(s.cost), `${tokens(s.tokens.total)} tokens`, `${pct(s.cacheHit)} cache hits`];
  return parts.join(' · ');
}
