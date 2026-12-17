import { safeLabel, shortPath } from '../../core/redact.js';
const TEST_RE = /\b(test|tests|jest|vitest|pytest|py\.test|mocha|rspec|phpunit|ctest|tox|nox|karma|ava|playwright|cypress|unittest|nextest)\b/i;
const BUILD_RE = /\b(build|tsc|webpack|rollup|esbuild|make|cmake|ninja|compile|msbuild|bazel|lint|eslint|ruff|mypy|pyright|clippy|typecheck|type-check|check|prettier|biome|gradle|gradlew|mvn)\b/i;
const GIT_DIFF_RE = /\bgit\s+(?:-[^\s]+\s+)*(diff|show|format-patch|log\s+[^|;&]*(?:-p\b|--patch\b))|\bgh\s+pr\s+diff\b/i;
const SEARCH_RE = /^(grep|rg|ag|ack|find|fd|ls|tree|dir|locate|select-string|get-childitem|gci|sls)\b/i;
/** Strip `cd x &&`, env assignments and wrappers so the meaningful command comes first. */
export function normaliseCommand(cmd) {
    let s = cmd.trim();
    for (let i = 0; i < 4; i++) {
        const before = s;
        s = s.replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/i, '');
        s = s.replace(/^(?:[A-Z_][A-Z0-9_]*=("[^"]*"|'[^']*'|\S*)\s+)+/, '');
        s = s.replace(/^(?:time|sudo|npx\s+--yes|env)\s+/i, '');
        s = s.replace(/^set-location\s+("[^"]*"|'[^']*'|\S+)\s*;\s*/i, '');
        if (s === before)
            break;
    }
    return s;
}
/** A short grouping key such as "npm test", "npx vitest", "git diff", "pytest". */
export function commandKey(cmd) {
    const s = normaliseCommand(cmd).split(/\s*(?:\|\||&&|\||;)\s*/)[0] ?? '';
    const raw = s.split(/\s+/).filter(Boolean);
    // `python -m module` keeps its module name before flags are dropped.
    const mIdx = raw.findIndex((w, i) => i === 1 && w === '-m');
    if (mIdx === 1 && raw[2] && /^(python3?|py)$/i.test(raw[0].replace(/^.*[\\/]/, '')))
        return `${raw[0].replace(/^.*[\\/]/, '').toLowerCase()} -m ${raw[2]}`;
    const words = raw.filter((w) => !w.startsWith('-')).map((w) => w.replace(/^["']|["']$/g, ''));
    if (words.length === 0)
        return 'shell';
    const head = words[0].replace(/^.*[\\/]/, '').toLowerCase();
    const twoWord = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'git', 'cargo', 'go', 'dotnet', 'python', 'python3', 'py', 'uv', 'poetry', 'docker', 'kubectl', 'gh', 'node', 'deno', 'make', 'mvn', 'gradle']);
    if (twoWord.has(head) && words[1]) {
        const second = words[1].replace(/^.*[\\/]/, '');
        if ((head === 'npm' || head === 'pnpm' || head === 'yarn' || head === 'bun') && second === 'run' && words[2])
            return `${head} run ${words[2]}`;
        if ((head === 'python' || head === 'python3' || head === 'py') && second === '-m' && words[2])
            return `${head} -m ${words[2]}`;
        return `${head} ${second}`;
    }
    return head;
}
export function classifyCommand(cmd) {
    const s = normaliseCommand(cmd);
    if (GIT_DIFF_RE.test(s))
        return 'tool.terminal.git_diff';
    const first = s.split(/\s*(?:\|\||&&|;)\s*/)[0] ?? s;
    if (TEST_RE.test(first))
        return 'tool.terminal.test';
    if (BUILD_RE.test(first))
        return 'tool.terminal.build';
    if (SEARCH_RE.test(first))
        return 'tool.terminal.search';
    return 'tool.terminal.other';
}
const str = (v) => (typeof v === 'string' ? v : undefined);
export function classifyTool(name, input, cwd) {
    const inp = input ?? {};
    switch (name) {
        case 'Bash':
        case 'PowerShell': {
            const cmd = str(inp.command) ?? '';
            return { category: classifyCommand(cmd), label: safeLabel(normaliseCommand(cmd), 70), groupKey: `${name}:${safeLabel(commandKey(cmd), 60)}` };
        }
        case 'BashOutput':
        case 'TaskOutput':
            return { category: 'tool.terminal.other', label: 'background shell output', groupKey: `${name}` };
        case 'Read':
        case 'NotebookRead': {
            const p = str(inp.file_path) ?? str(inp.notebook_path) ?? '';
            const range = inp.offset !== undefined || inp.limit !== undefined ? `${inp.offset ?? 0}+${inp.limit ?? ''}` : 'full';
            return { category: 'tool.read', label: shortPath(p, cwd), groupKey: `Read:${p.toLowerCase()}`, filePath: p, range };
        }
        case 'Edit':
        case 'MultiEdit':
        case 'Write':
        case 'NotebookEdit': {
            const p = str(inp.file_path) ?? str(inp.notebook_path) ?? '';
            return { category: 'tool.edit', label: shortPath(p, cwd), groupKey: `${name}:${p.toLowerCase()}`, filePath: p };
        }
        case 'Grep':
            return { category: 'tool.search', label: safeLabel(`grep ${str(inp.pattern) ?? ''}`, 60), groupKey: 'Grep' };
        case 'Glob':
            return { category: 'tool.search', label: safeLabel(`glob ${str(inp.pattern) ?? ''}`, 60), groupKey: 'Glob' };
        case 'LS':
            return { category: 'tool.search', label: 'ls', groupKey: 'LS' };
        case 'WebFetch': {
            let host = 'web page';
            try {
                host = new URL(str(inp.url) ?? '').hostname;
            }
            catch { /* ignore */ }
            return { category: 'tool.web', label: safeLabel(`fetch ${host}`), groupKey: `WebFetch:${safeLabel(host)}` };
        }
        case 'WebSearch':
            return { category: 'tool.web', label: safeLabel(`search "${str(inp.query) ?? ''}"`, 60), groupKey: 'WebSearch' };
        case 'Task':
        case 'Agent': {
            const t = str(inp.subagent_type) ?? 'agent';
            return { category: 'tool.subagent', label: safeLabel(`${t}: ${str(inp.description) ?? ''}`, 60), groupKey: `Agent:${t}` };
        }
        case 'Skill':
            return { category: 'tool.skill', label: safeLabel(`skill ${str(inp.skill) ?? str(inp.name) ?? ''}`, 60), groupKey: `Skill:${str(inp.skill) ?? ''}` };
        default:
            if (name.startsWith('mcp__')) {
                const [, server = '', tool = ''] = name.split('__');
                return { category: 'tool.mcp', label: safeLabel(`${server} › ${tool}`), groupKey: safeLabel(name, 120) };
            }
            return { category: 'tool.other', label: safeLabel(name), groupKey: safeLabel(name, 120) };
    }
}
/** Map an attachment record type (Claude Code ≥2.1.3xx) to a context category. */
export function classifyAttachment(type) {
    switch (type) {
        case 'deferred_tools_delta':
        case 'agent_listing_delta':
        case 'mcp_instructions_delta':
            return 'system';
        case 'skill_listing':
        case 'invoked_skills':
            return 'tool.skill';
        case 'instructions':
        case 'nested_memory':
        case 'memory':
            return 'instructions';
        case 'file':
        case 'edited_text_file':
        case 'compact_file_reference':
            return 'tool.read';
        default:
            return 'injected';
    }
}
