import { findPrice } from '../core/pricing.js';
import { requestCost } from '../core/cost.js';
import { pct, tok, usd } from '../render/format.js';
const LINKS = {
    rtk: { label: 'RTK (filters command output)', url: 'https://github.com/rtk-ai/rtk' },
    contextMode: { label: 'Context Mode (indexes large outputs)', url: 'https://github.com/mksglu/context-mode' },
    codeMode: { label: 'Claude Code Code Mode (experimental)', url: 'https://code.claude.com/docs/en/code-mode' },
    mcp: { label: 'MCP servers & tool search', url: 'https://code.claude.com/docs/en/mcp' },
    memory: { label: 'Managing CLAUDE.md memory', url: 'https://code.claude.com/docs/en/memory' },
    costs: { label: 'Managing costs in Claude Code', url: 'https://code.claude.com/docs/en/costs' },
    subagents: { label: 'Subagents', url: 'https://code.claude.com/docs/en/sub-agents' },
    models: { label: 'Model configuration', url: 'https://code.claude.com/docs/en/model-config' },
    caching: { label: 'Prompt caching', url: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching' },
    serena: { label: 'Serena (symbol-level code navigation)', url: 'https://github.com/oraios/serena' },
};
const W = { high: 3, medium: 2, low: 1 };
function sumBy(items, pred) {
    let tokens = 0;
    let cumulative = 0;
    let cost = 0;
    let n = 0;
    for (const i of items)
        if (pred(i)) {
            tokens += i.tokens;
            cumulative += i.cumulative;
            cost += i.cost;
            n++;
        }
    return { tokens, cumulative, cost, n };
}
/** Upper-bound savings if every matching output had been capped at `cap` tokens. */
function capSavings(items, cap) {
    let tokens = 0;
    let cost = 0;
    for (const i of items) {
        if (i.tokens <= cap || i.tokens === 0)
            continue;
        const frac = (i.tokens - cap) / i.tokens;
        tokens += i.cumulative * frac;
        cost += i.cost * frac;
    }
    return { tokens, cost };
}
const inputCost = (a) => a.cost.input + a.cost.cacheRead + a.cost.cacheWrite;
const share = (a, cost) => (inputCost(a) > 0 ? cost / inputCost(a) : 0);
const isTerminal = (c) => c.startsWith('tool.terminal');
function topItems(items, pred, n) {
    // Aggregate by group key so repeated commands show once.
    const groups = new Map();
    for (const i of items) {
        if (!pred(i))
            continue;
        const g = groups.get(i.groupKey);
        if (!g)
            groups.set(i.groupKey, { ...i, count: 1 });
        else {
            g.count++;
            g.tokens += i.tokens;
            g.cumulative += i.cumulative;
            g.cost += i.cost;
            if (i.tokens > g.tokens)
                g.label = i.label;
        }
    }
    return [...groups.values()].sort((x, y) => y.cost - x.cost).slice(0, n);
}
const describe = (i) => `${i.count && i.count > 1 && /^(Bash|PowerShell):/.test(i.groupKey) ? i.groupKey.split(':').slice(1).join(':') + ' commands' : i.label || i.groupKey}: ${tok(i.tokens)} tokens${i.count && i.count > 1 ? ` over ${i.count} runs` : ''}, ${tok(i.cumulative)} cumulative (${usd(i.cost)})`;
export const RULES = [
    {
        id: 'terminal-output',
        title: 'Excessive terminal output',
        detect: 'Terminal output (all shell categories) ≥ 15% of attributed input cost, or a single command output ≥ 8k tokens while terminal output is ≥ 5% of input cost.',
        evaluate({ a, env }) {
            const t = sumBy(a.items, (i) => isTerminal(i.category));
            const s = share(a, t.cost);
            const biggest = a.items.filter((i) => isTerminal(i.category)).reduce((m, i) => Math.max(m, i.tokens), 0);
            if (!(s >= 0.15 || (biggest >= 8000 && s >= 0.05)) || t.cost <= 0)
                return null;
            const sav = capSavings(a.items.filter((i) => isTerminal(i.category)), 2000);
            const actions = [
                'Pipe long commands through filters (e.g. `| tail -n 50`, `| grep -E "error|FAIL"`).',
                'Prefer quiet or summary flags (`--quiet`, `-q`, `--silent`, `--stat`).',
                'Ask Claude to report only the relevant part of long outputs.',
            ];
            if (!env?.detectedTools.rtk)
                actions.push('Consider RTK, which rewrites common commands to return filtered output.');
            if (!env?.detectedTools.contextMode)
                actions.push('Consider Context Mode for very large outputs that need searching rather than reading.');
            return {
                detected: `Terminal output accounts for ${pct(s)} of attributed input cost.`,
                evidence: [
                    `${t.n} command outputs, ${tok(t.tokens)} tokens introduced, ${tok(t.cumulative)} tokens processed across later requests (${usd(t.cost)}).`,
                    ...topItems(a.items, (i) => isTerminal(i.category), 3).map(describe),
                ],
                why: 'Every token of output stays in context and is re-processed (mostly as cache reads) by each subsequent request until compaction.',
                actions,
                savings: sav.cost > 0 ? `≤ ${tok(sav.tokens)} processed tokens / ≤ ${usd(sav.cost)} this session if each output had been capped at 2k tokens (upper bound).` : undefined,
                tradeoffs: 'Over-filtering can hide the line Claude needs, causing an extra command run.',
                links: [LINKS.rtk, LINKS.contextMode],
                impact: s >= 0.25 ? 'high' : 'medium',
                confidence: a.attribution.calibratedShare >= 0.6 ? 'high' : 'medium',
            };
        },
    },
    {
        id: 'test-build-logs',
        title: 'Verbose test and build logs',
        detect: 'Test + build/lint logs ≥ 8% of attributed input cost, or a single test/build output ≥ 5k tokens.',
        evaluate({ a }) {
            const pred = (i) => i.category === 'tool.terminal.test' || i.category === 'tool.terminal.build';
            const t = sumBy(a.items, pred);
            const s = share(a, t.cost);
            const biggest = a.items.filter(pred).reduce((m, i) => Math.max(m, i.tokens), 0);
            if (!(s >= 0.08 || biggest >= 5000) || t.cost <= 0)
                return null;
            const sav = capSavings(a.items.filter(pred), 1500);
            return {
                detected: `Test and build output: ${tok(t.tokens)} tokens introduced, ${pct(s)} of attributed input cost.`,
                evidence: [`${t.n} runs; largest single output ${tok(biggest)} tokens.`, ...topItems(a.items, pred, 3).map(describe)],
                why: 'Passing-test listings and full build logs are rarely needed after the first read, yet they persist in context.',
                actions: [
                    'Use concise reporters (`vitest --reporter=dot`, `pytest -q`, `jest --silent`, `cargo test -q`).',
                    'Run the failing test file only, not the whole suite, while iterating.',
                    'Return failures and the summary line instead of the complete log.',
                ],
                savings: sav.cost > 0 ? `≤ ${usd(sav.cost)} this session if each log had been capped at 1.5k tokens (upper bound; overlaps "Excessive terminal output").` : undefined,
                tradeoffs: 'Quiet modes can omit warnings that matter; keep full output for the final verification run.',
                links: [LINKS.rtk],
                impact: s >= 0.15 ? 'high' : 'medium',
                confidence: 'high',
            };
        },
    },
    {
        id: 'git-diffs',
        title: 'Large Git diffs',
        detect: 'Git diff/show output ≥ 5% of attributed input cost, or a single diff ≥ 5k tokens.',
        evaluate({ a }) {
            const pred = (i) => i.category === 'tool.terminal.git_diff';
            const t = sumBy(a.items, pred);
            const biggest = a.items.filter(pred).reduce((m, i) => Math.max(m, i.tokens), 0);
            const s = share(a, t.cost);
            if (!(s >= 0.05 || biggest >= 5000) || t.cost <= 0)
                return null;
            return {
                detected: `Git diffs introduced ${tok(t.tokens)} tokens (${pct(s)} of attributed input cost).`,
                evidence: [`${t.n} diff outputs; largest ${tok(biggest)} tokens.`, ...topItems(a.items, pred, 2).map(describe)],
                why: 'Whole-repository diffs include generated files and unrelated changes.',
                actions: ['Start with `git diff --stat`, then diff specific files.', 'Exclude lockfiles and generated code (`git diff -- . ":(exclude)package-lock.json"`).'],
                tradeoffs: 'Reviewing file by file takes more tool calls.',
                links: [LINKS.costs],
                impact: s >= 0.1 ? 'medium' : 'low',
                confidence: 'high',
            };
        },
    },
    {
        id: 'research-outputs',
        title: 'Large research and tool outputs',
        detect: 'Web, MCP and Grep/Glob results ≥ 15% of attributed input cost, or a single result ≥ 10k tokens while they are ≥ 3% of input cost.',
        evaluate({ a, env }) {
            const pred = (i) => i.category === 'tool.web' || i.category === 'tool.mcp' || i.category === 'tool.search';
            const t = sumBy(a.items, pred);
            const s = share(a, t.cost);
            const biggest = a.items.filter(pred).reduce((m, i) => Math.max(m, i.tokens), 0);
            if (!(s >= 0.15 || (biggest >= 10000 && s >= 0.03)) || t.cost <= 0)
                return null;
            const actions = ['Use narrower queries (specific paths, `head_limit`, file-type filters).', 'Process large JSON/HTML locally (jq, scripts) and return only the needed fields.'];
            if (!env?.detectedTools.contextMode)
                actions.push('Consider Context Mode to index large outputs and retrieve only matching sections.');
            if (!env?.detectedTools.codeMode)
                actions.push('Consider Code Mode (experimental) so several tool calls run in code and only results return.');
            return {
                detected: `Search, web and MCP results account for ${pct(s)} of attributed input cost.`,
                evidence: [`${t.n} results, ${tok(t.tokens)} tokens introduced; largest ${tok(biggest)}.`, ...topItems(a.items, pred, 3).map(describe)],
                why: 'Raw search and web payloads are often far larger than the facts extracted from them.',
                actions,
                tradeoffs: 'Tighter queries can miss context; indexing tools add their own tool definitions to every request.',
                links: [LINKS.contextMode, LINKS.codeMode],
                impact: s >= 0.25 ? 'high' : 'medium',
                confidence: 'medium',
            };
        },
    },
    {
        id: 'repeated-reads',
        title: 'Redundant file reads',
        detect: 'Same file and range re-read with identical content (by fingerprint), within the same context (no compaction in between): ≥ 3 such reads or ≥ 5k redundant tokens.',
        evaluate({ a }) {
            const rr = a.repeatedReads.filter((r) => r.unchangedReads > 0);
            const n = rr.reduce((x, r) => x + r.unchangedReads, 0);
            const toks = rr.reduce((x, r) => x + r.redundantTokens, 0);
            const cost = rr.reduce((x, r) => x + r.redundantCost, 0);
            if (!(n >= 3 || toks >= 5000))
                return null;
            const afterCompact = a.repeatedReads.reduce((x, r) => x + r.afterCompactionReads, 0);
            return {
                detected: `${rr.length} file(s) re-read ${n} times without any detectable change.`,
                evidence: [
                    ...rr.slice(0, 4).map((r) => `${r.label}: ${r.reads} reads, ${r.unchangedReads} unchanged (${tok(r.redundantTokens)} tokens, ${usd(r.redundantCost)})`),
                    afterCompact ? `${afterCompact} re-read(s) after compaction were excluded as legitimate.` : 'Re-reads after compaction are excluded as legitimate.',
                ],
                why: 'An unchanged file is already in context; reading it again adds a second copy that is re-processed on every later request.',
                actions: ['Reference earlier reads instead of re-reading.', 'Use offset/limit to read only the needed range.', 'Use Grep to locate symbols before reading.'],
                savings: cost > 0 ? `≈ ${usd(cost)} and ${tok(rr.reduce((x, r) => x + r.redundantCumulative, 0))} processed tokens attributed to redundant reads this session.` : undefined,
                tradeoffs: 'Re-reading is reasonable when unsure whether a tool or the user changed the file.',
                links: [LINKS.costs],
                impact: cost > 0.5 || toks > 20000 ? 'high' : 'medium',
                confidence: 'high',
            };
        },
    },
    {
        id: 'large-file-reads',
        title: 'Large whole-file reads',
        detect: 'Full-file Read results ≥ 10k tokens each.',
        evaluate({ a, env }) {
            const big = a.items.filter((i) => i.tool === 'Read' && i.range === 'full' && i.tokens >= 10000);
            if (big.length === 0)
                return null;
            const t = sumBy(big, () => true);
            const actions = ['Read targeted line ranges (offset/limit) after locating code with Grep.', 'Split very large source files where that also helps humans.'];
            if (!env?.detectedTools.serena)
                actions.push('Consider symbol-level navigation (e.g. Serena) for large codebases.');
            return {
                detected: `${big.length} whole-file read(s) of ≥ 10k tokens.`,
                evidence: [`${tok(t.tokens)} tokens introduced, ${tok(t.cumulative)} processed (${usd(t.cost)}).`, ...big.sort((x, y) => y.cost - x.cost).slice(0, 3).map(describe)],
                why: 'Large files stay in context long after the relevant part has been used.',
                actions,
                tradeoffs: 'Partial reads can miss related code; balance against extra tool calls.',
                links: [LINKS.serena],
                impact: share(a, t.cost) >= 0.1 ? 'medium' : 'low',
                confidence: 'high',
            };
        },
    },
    {
        id: 'tool-definitions',
        title: 'Tool-definition overhead',
        detect: 'MCP tool definitions ≥ 5k tokens in the prompt prefix, or MCP servers whose tools were loaded but never called.',
        evaluate({ a, env }) {
            const mcpDef = a.attribution.baseline.find((b) => b.label.startsWith('MCP tool definitions'));
            const usedServers = new Set(Object.keys(a.session.toolCallsByName).filter((n) => n.startsWith('mcp__')).map((n) => n.split('__')[1]));
            const configured = env?.mcpServers.map((m) => m.name) ?? [];
            const unused = configured.filter((s) => !usedServers.has(s) && ![...usedServers].some((u) => u.includes(s)));
            const sys = a.attribution.categories.system;
            if (!((mcpDef && mcpDef.tokens >= 5000) || unused.length >= 2))
                return null;
            const actions = [];
            if (unused.length)
                actions.push(`Disable MCP servers not used in this session: ${unused.slice(0, 6).join(', ')}${unused.length > 6 ? '…' : ''}.`);
            if (env && !env.detectedTools.toolSearch)
                actions.push('Re-enable MCP tool search (ENABLE_TOOL_SEARCH) so definitions load on demand.');
            if (env && !env.detectedTools.codeMode)
                actions.push('Investigate Code Mode (experimental) if you use many MCP tools.');
            actions.push('Review enabled plugins; each can add tools, skills and instructions.');
            return {
                detected: mcpDef ? `MCP tool definitions occupy ≈${tok(mcpDef.tokens)} tokens of every request's prefix.` : `${unused.length} configured MCP servers had no tool calls this session.`,
                evidence: [
                    `System prompt & tool definitions: ≈${tok(a.attribution.baseline.reduce((n, b) => n + b.tokens, 0))} tokens per main-conversation request; ${tok(sys.cumulative)} processed across all threads (${usd(sys.cost)}).`,
                    ...a.attribution.baseline.map((b) => `${b.label}: ≈${tok(b.tokens)}`),
                    ...(unused.length ? [`Configured but unused here: ${unused.join(', ')}`] : []),
                ],
                why: 'Tool definitions are sent with every request. Cached prefixes are cheap per request but add up over hundreds of requests and on every cache rebuild.',
                actions,
                tradeoffs: 'Servers needed only occasionally can be enabled per project instead of globally.',
                links: [LINKS.mcp, LINKS.codeMode],
                impact: share(a, sys.cost) >= 0.2 ? 'medium' : 'low',
                confidence: mcpDef ? 'high' : 'medium',
            };
        },
    },
    {
        id: 'instructions',
        title: 'Large instruction files',
        detect: 'Logged CLAUDE.md / memory instructions ≥ 5k tokens, or skill listings and skill bodies ≥ 10k tokens.',
        evaluate({ a }) {
            // Per-conversation overhead: measured on the main thread only (each subagent gets its own copy).
            const ins = { ...sumBy(a.items, (i) => i.thread === 'main' && i.category === 'instructions'), introduced: 0 };
            ins.introduced = ins.tokens;
            const sk = { ...sumBy(a.items, (i) => i.thread === 'main' && i.category === 'tool.skill'), introduced: 0 };
            sk.introduced = sk.tokens;
            if (!(ins.introduced >= 5000 || sk.introduced >= 10000))
                return null;
            const ev = [];
            if (ins.introduced)
                ev.push(`Instruction files: ≈${tok(ins.introduced)} tokens introduced, ${tok(ins.cumulative)} processed (${usd(ins.cost)}).`);
            if (sk.introduced)
                ev.push(`Skills (listings + loaded skill bodies): ≈${tok(sk.introduced)} tokens, ${tok(sk.cumulative)} processed (${usd(sk.cost)}).`);
            return {
                detected: ins.introduced >= 5000 ? `Project instructions and memory add ≈${tok(ins.introduced)} tokens.` : `Skills add ≈${tok(sk.introduced)} tokens of context.`,
                evidence: ev,
                why: 'Instruction files and skill listings are injected into every conversation and re-processed with each request.',
                actions: [
                    'Remove duplicated or outdated guidance; consolidate overlapping sections.',
                    'Move specialised procedures into skills or imported files loaded only when needed.',
                    'Disable plugins whose skills you do not use.',
                ],
                tradeoffs: 'Keep important project constraints — losing them costs more in mistakes than it saves in tokens.',
                links: [LINKS.memory],
                impact: 'low',
                confidence: 'high',
            };
        },
    },
    {
        id: 'cache',
        title: 'Cache performance',
        detect: 'Cache rebuilds (≥ 20k tokens and > 50% of the prompt re-written) ≥ 2, or uncached share in the second half ≥ 2× the first half and ≥ 5 points higher.',
        evaluate({ a }) {
            const rb = a.cache.rebuilds;
            const f = a.cache.firstHalfUncachedShare;
            const s = a.cache.secondHalfUncachedShare;
            const drift = f !== null && s !== null && s >= 2 * f && s - f >= 0.05;
            if (!(rb.length >= 2 || drift))
                return null;
            const byCause = new Map();
            for (const r of rb) {
                const k = r.likelyCause.replace(/\d+ min idle/, 'N min idle').replace(/\(.*→.*\)/, '');
                const e = byCause.get(k) ?? { n: 0, tokens: 0 };
                e.n++;
                e.tokens += r.rebuiltTokens;
                byCause.set(k, e);
            }
            const idle = rb.filter((r) => r.likelyCause.includes('idle'));
            const actions = [];
            if (idle.length)
                actions.push('Long idle gaps expire the prompt cache; consider /compact or a fresh session when returning after a break on a large context.');
            if (rb.some((r) => r.likelyCause.startsWith('model switch')))
                actions.push('Avoid switching models mid-session: each model has a separate cache.');
            if (rb.some((r) => r.likelyCause.startsWith('unknown')))
                actions.push('Check for changes to MCP servers, plugins or CLAUDE.md during the session.');
            if (drift)
                actions.push('Uncached input rose in the second half; review configuration changes made mid-session.');
            return {
                detected: `${rb.length} cache rebuild(s) detected${drift ? '; uncached input share increased over the session' : ''}.`,
                evidence: [
                    ...[...byCause.entries()].map(([k, v]) => `${v.n}× ${k}: ${tok(v.tokens)} tokens re-written`),
                    ...(drift ? [`Uncached share: ${pct(f, 1)} (first half) → ${pct(s, 1)} (second half).`] : []),
                    `Overall cache hit ratio ${pct(a.cache.hitRatio, 1)} (cache reads ÷ all prompt tokens).`,
                ],
                why: 'A cache write costs 1.25–2× the base input price; a cache read costs 0.025–0.1×. Rebuilding a large prefix is expensive.',
                actions,
                tradeoffs: 'Causes are inferred from timing and model changes; correlation is not proof.',
                links: [LINKS.caching],
                impact: rb.length >= 4 ? 'medium' : 'low',
                confidence: rb.every((r) => r.evidence === 'strong') ? 'medium' : 'low',
            };
        },
    },
    {
        id: 'context-growth',
        title: 'Excessive context growth',
        detect: 'Average prompt ≥ 150k tokens over ≥ 30 main requests, or peak context ≥ 60% of the window, with ≥ 10 user prompts in one session.',
        evaluate({ a }) {
            const main = a.threads.find((t) => t.id === 'main');
            if (!main || main.requests < 30)
                return null;
            const avg = main.promptTokens / main.requests;
            const peakShare = a.context.windowSize ? a.context.peak / a.context.windowSize : 0;
            if (!((avg >= 150_000 || peakShare >= 0.6) && a.session.userPrompts >= 10))
                return null;
            return {
                detected: `Average prompt is ${tok(avg)} tokens across ${main.requests} ${main.requests === 1 ? 'request' : 'requests'} (peak ${pct(peakShare)} of the window).`,
                evidence: [
                    `${a.session.userPrompts} user prompts and ${a.session.compactions} compaction(s) in one session.`,
                    a.context.growthPerRequest !== null ? `Context grows ≈${tok(a.context.growthPerRequest)} tokens per request since the last compaction.` : '',
                    `Every request re-processes the whole context: ${tok(main.promptTokens)} prompt tokens in total.`,
                ].filter(Boolean),
                why: 'The cost of each request scales with the context size, so unrelated earlier work makes every later step more expensive.',
                actions: ['Start a fresh session at natural task boundaries.', 'Use /compact with a focus instruction before moving to a new subtask.', 'Keep unrelated tasks in separate sessions.'],
                tradeoffs: 'A fresh session loses working memory; summarise decisions into notes or CLAUDE.md first. Savings cannot be estimated reliably.',
                links: [LINKS.costs],
                impact: avg >= 300_000 ? 'high' : 'medium',
                confidence: 'medium',
            };
        },
    },
    {
        id: 'subagents',
        title: 'Subagent consumption',
        detect: 'Subagent requests ≥ 25% of session cost, or ≥ 5 subagents of the same type while subagents are ≥ 10% of session cost.',
        evaluate({ a }) {
            const subs = a.threads.filter((t) => t.isSubagent);
            if (subs.length === 0)
                return null;
            const subCost = subs.reduce((n, t) => n + t.cost, 0);
            const s = a.cost.total > 0 ? subCost / a.cost.total : 0;
            const byType = new Map();
            for (const t of subs)
                byType.set(t.label.split(':')[0], (byType.get(t.label.split(':')[0]) ?? 0) + 1);
            const crowded = s >= 0.1 ? [...byType.entries()].filter(([, n]) => n >= 5) : [];
            if (!(s >= 0.25 || crowded.length))
                return null;
            return {
                detected: `${subs.length} subagents consumed ${pct(s)} of session cost (${usd(subCost)}).`,
                evidence: [
                    ...subs.sort((x, y) => y.cost - x.cost).slice(0, 4).map((t) => `${t.label}: ${t.requests} ${t.requests === 1 ? 'request' : 'requests'}, ${tok(t.promptTokens)} prompt tokens, ${usd(t.cost)}`),
                    ...crowded.map(([k, n]) => `${n} subagents of type "${k}".`),
                ],
                why: 'Each subagent starts its own context with its own system prompt and tool definitions; parallel agents can repeat the same exploration.',
                actions: ['Give subagents narrow, non-overlapping briefs.', 'Avoid parallel agents researching the same question.', 'Use cheaper models for search-style subagents where quality allows.'],
                tradeoffs: 'Subagents keep the main context small; removing them can increase main-context cost.',
                links: [LINKS.subagents],
                impact: s >= 0.4 ? 'high' : 'medium',
                confidence: 'high',
            };
        },
    },
    {
        id: 'model-choice',
        title: 'Expensive model usage',
        detect: 'Subagents on a top-tier model (Fable/Mythos/Opus) costing ≥ 10% of the session; counterfactual priced with Sonnet 5.5 rates on the same token counts.',
        evaluate({ a }) {
            const topTier = (m) => /fable|mythos|opus/i.test(m);
            const subs = a.threads.filter((t) => t.isSubagent && t.models.some(topTier));
            const cost = subs.reduce((n, t) => n + t.cost, 0);
            if (subs.length === 0 || a.cost.total <= 0 || cost / a.cost.total < 0.1)
                return null;
            // Counterfactual: same token counts priced at Sonnet 5.5 (real counts would differ).
            const altCost = findPrice('claude-sonnet-5-5')
                ? subs.reduce((n, t) => n + requestCost({ model: 'claude-sonnet-5-5', timestamp: Date.now(), usage: t.usage, webSearchRequests: 0 }).total, 0)
                : cost;
            const alt = cost - altCost;
            return {
                detected: `${subs.length} subagent(s) ran on a top-tier model, costing ${usd(cost)} (${pct(cost / a.cost.total)} of the session).`,
                evidence: subs.slice(0, 4).map((t) => `${t.label}: ${t.models.join(', ')} — ${usd(t.cost)}`),
                why: 'Exploration, search and summarisation subagents often do not need the most capable model.',
                actions: ['Set `model: haiku` or `model: sonnet` in custom subagent definitions for search and summarisation work.', 'Keep top-tier models for complex reasoning and final review.'],
                savings: alt > 0 ? `≈ ${usd(alt)} if the same token counts had been processed at Sonnet 5.5 rates (counterfactual; real token counts and quality would differ).` : undefined,
                tradeoffs: 'Cheaper models may need more turns or miss subtle issues. Short prompts do not imply simple tasks.',
                links: [LINKS.models, LINKS.subagents],
                impact: cost / a.cost.total >= 0.3 ? 'medium' : 'low',
                confidence: 'low',
            };
        },
    },
];
export function recommend(ctx) {
    const out = [];
    for (const rule of RULES) {
        let r = null;
        try {
            r = rule.evaluate(ctx);
        }
        catch (e) {
            // A broken rule must not hide the others, but it must not fail silently either.
            ctx.a.notes.push(`Rule "${rule.id}" failed and was skipped: ${e?.message ?? String(e)}`);
            r = null;
        }
        if (!r)
            continue;
        const score = W[r.impact] * 2 + W[r.confidence];
        const priority = score >= 8 ? 'high' : score >= 6 ? 'medium' : 'low';
        out.push({ id: rule.id, title: rule.title, priority, score, ...r });
    }
    return out.sort((x, y) => y.score - x.score);
}
