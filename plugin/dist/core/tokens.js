/**
 * Heuristic token estimation.
 *
 * Exact Claude tokenisation is not available offline. We estimate from characters with a
 * content-aware ratio (prose ≈ 3.9 chars/token, code/JSON/logs ≈ 3.2, CJK ≈ 1 char/token).
 * The analysis engine then calibrates these estimates per session against authoritative
 * request-level usage (see METHODOLOGY.md), so the ratio only needs to be roughly right.
 */
export const PROSE_CHARS_PER_TOKEN = 3.9;
export const CODE_CHARS_PER_TOKEN = 3.2;
const SAMPLE = 20_000;
function isSymbol(c) {
    // { } ( ) [ ] ; = < > " ' : , / \ | & * + - _ ` $ #
    return (c === 123 || c === 125 || c === 40 || c === 41 || c === 91 || c === 93 || c === 59 || c === 61 ||
        c === 60 || c === 62 || c === 34 || c === 39 || c === 58 || c === 44 || c === 47 || c === 92 ||
        c === 124 || c === 38 || c === 42 || c === 43 || c === 45 || c === 95 || c === 96 || c === 36 || c === 35);
}
export function estimateTokens(text) {
    if (!text)
        return 0;
    const n = text.length;
    const step = n > SAMPLE ? Math.floor(n / SAMPLE) : 1;
    let sampled = 0;
    let cjk = 0;
    let sym = 0;
    for (let i = 0; i < n; i += step) {
        const c = text.charCodeAt(i);
        sampled++;
        if (c >= 0x2e80 && c <= 0xffef)
            cjk++;
        else if (isSymbol(c))
            sym++;
    }
    const cjkFrac = cjk / sampled;
    const symFrac = sym / sampled;
    const cpt = symFrac > 0.08 ? CODE_CHARS_PER_TOKEN : PROSE_CHARS_PER_TOKEN;
    return Math.max(1, Math.round((n * (1 - cjkFrac)) / cpt + n * cjkFrac));
}
/** Anthropic image token approximation: (width × height) / 750, default ≈1,600 when unknown. */
export function estimateImageTokens(width, height) {
    if (width && height)
        return Math.min(Math.round((width * height) / 750), 6_400);
    return 1_600;
}
