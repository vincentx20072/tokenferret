import os from 'node:os';
/**
 * Redaction for any human-readable label TokenFerret displays or stores (commands, paths, tool names).
 * TokenFerret never stores raw prompts, file contents or tool outputs; labels are the only free text,
 * so they are scrubbed of likely secrets and control characters, and truncated.
 *
 * Every pattern is linear-time on its own and input is capped at MAX_INPUT characters, because
 * labels come from transcripts, which are untrusted. Redaction is best-effort, not a guarantee.
 */
/** Labels are short; anything beyond this is never displayed, so it is not scanned either. */
const MAX_INPUT = 4096;
/**
 * C0/C1 control characters (including ESC), which could drive a terminal if printed, plus Unicode
 * bidi embedding/override/isolate controls and zero-width characters, which can reorder or hide text
 * (Trojan Source, CVE-2021-42574). All are replaced by a space.
 */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
/** Bounded identifier fragment around a sensitive word (unbounded `*` here was quadratic). */
const ID = '[A-Za-z0-9_]{0,40}';
const SENSITIVE = '(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTH|CREDENTIAL)';
const VALUE = `("[^"]*"|'[^']*'|\\S+)`;
const PATTERNS = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '<private-key>'],
    [/(:\/\/[^:/\s@]+:)[^@\s]+@/g, '$1***@'],
    [/\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}/g, 'sk-***'],
    [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g, 'sk_***'],
    [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, 'gh*_***'],
    [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, 'github_pat_***'],
    [/\bglpat-[A-Za-z0-9_-]{16,}/g, 'glpat-***'],
    [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA***'],
    [/\bAIza[0-9A-Za-z_-]{30,}/g, 'AIza***'],
    [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, 'xox*-***'],
    [/\bnpm_[A-Za-z0-9]{30,}/g, 'npm_***'],
    [/\bpypi-[A-Za-z0-9_-]{16,}/g, 'pypi-***'],
    [/\bhf_[A-Za-z0-9]{30,}/g, 'hf_***'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '<jwt>'],
    [/(\b(?:Bearer|Basic|Digest|Token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
    // curl -u user:pass / --user user:pass (only when the value looks like credentials)
    [/(\s(?:-u|--user)(?:=|\s+))\S*:\S*/g, '$1***'],
    // mysql -pSECRET (password glued to the flag)
    [/(\b(?:mysql|mysqldump|mariadb)\b[^|;&\n]{0,200}?\s-p)[^\s-]\S*/gi, '$1***'],
    // sshpass -p SECRET / sshpass -pSECRET
    [/(\bsshpass\b[^|;&\n]{0,200}?\s-p\s*)[^\s-]\S*/gi, '$1***'],
    // openssl -pass pass:SECRET (env: and file: references are not secrets and are left as-is)
    [/((?:^|\s)-pass\s+pass:)\S+/g, '$1***'],
    // --flag value; skips values already masked above or that are env:/file: references
    [/(--?(?:password|passwd|pass|token|secret|api-?key|key|auth)(?:=|\s+))(?!(?:env|file):|pass:\*\*\*)("[^"]*"|'[^']*'|\S+)/gi, '$1***'],
    // KEY=value, "password": "value", apiToken: value
    [new RegExp(`\\b(${ID}${SENSITIVE}${ID}["']?\\s*[=:]\\s*)${VALUE}`, 'gi'), '$1***'],
    // whitespace-separated value after an underscore-style key name: aws_secret_access_key VALUE
    [new RegExp(`\\b(${ID}_${SENSITIVE}\\b["']?\\s+)${VALUE}`, 'gi'), '$1***'],
    [/\b[A-Fa-f0-9]{32,}\b/g, '<hex>'],
    [/[A-Za-z0-9+/]{48,}={0,2}/g, '<base64>'],
];
export function redact(text) {
    let out = text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) : text;
    out = out.replace(CONTROL, ' ');
    for (const [re, rep] of PATTERNS)
        out = out.replace(re, rep);
    return out;
}
/** Redact, collapse whitespace and truncate to `max` characters. */
export function safeLabel(text, max = 60) {
    if (!text)
        return '';
    const s = redact(text).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
/**
 * Show a path relative to the project directory when possible, otherwise with the home directory
 * shown as `~`, so labels never carry the user's account name.
 */
export function shortPath(p, cwd, max = 60) {
    if (!p)
        return '';
    let s = p.replace(/\\/g, '/');
    const under = (dir) => {
        const d = dir.replace(/\\/g, '/').replace(/\/$/, '');
        return d && s.toLowerCase().startsWith(d.toLowerCase() + '/') ? d.length + 1 : 0;
    };
    const inCwd = cwd ? under(cwd) : 0;
    const inHome = inCwd ? 0 : under(os.homedir());
    if (inCwd)
        s = s.slice(inCwd);
    else if (inHome)
        s = '~/' + s.slice(inHome);
    s = redact(s).replace(/\s+/g, ' ');
    if (s.length > max)
        s = '…' + s.slice(s.length - max + 1);
    return s;
}
