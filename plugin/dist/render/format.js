/** Number and time formatting shared by renderers and recommendation text. */
export const int = (n) => Math.round(n).toLocaleString('en-US');
/** 482650 → "483k", 1_250_000 → "1.25M", 950 → "950". */
export function tok(n) {
    const a = Math.abs(n);
    if (a >= 1e9)
        return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6)
        return (n / 1e6).toFixed(a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2) + 'M';
    if (a >= 999_500)
        return (n / 1e6).toFixed(2) + 'M'; // would otherwise round to "1000k"
    if (a >= 1e4)
        return Math.round(n / 1e3) + 'k';
    if (a >= 1e3)
        return (n / 1e3).toFixed(1) + 'k';
    return String(Math.round(n));
}
export function usd(n, digits) {
    if (n === null || n === undefined || !Number.isFinite(n))
        return 'n/a';
    const a = Math.abs(n);
    const d = digits ?? (a >= 100 ? 0 : a >= 1 ? 2 : a >= 0.01 ? 3 : 4);
    return (n < 0 ? '-$' : '$') + a.toFixed(d);
}
export function pct(n, digits = 0) {
    if (n === null || n === undefined || !Number.isFinite(n))
        return 'n/a';
    return (n * 100).toFixed(digits) + '%';
}
export function duration(ms) {
    if (!Number.isFinite(ms) || ms <= 0)
        return '0s';
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (d)
        return `${d}d ${h}h`;
    if (h)
        return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m)
        return `${m}m ${String(sec).padStart(2, '0')}s`;
    return `${sec}s`;
}
export function dateTime(ms) {
    if (!ms)
        return 'n/a';
    const d = new Date(ms);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
