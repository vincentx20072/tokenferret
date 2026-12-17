export const PARENTS = {
    assistant: 'Assistant responses',
    tool: 'Tool results',
    'tool.terminal': 'Terminal output',
};
export const CATEGORIES = {
    system: { id: 'system', name: 'System prompt & tool definitions' },
    instructions: { id: 'instructions', name: 'Project instructions & memory' },
    user: { id: 'user', name: 'User prompts' },
    'assistant.text': { id: 'assistant.text', name: 'Assistant text & tool calls', parent: 'assistant' },
    'assistant.thinking': { id: 'assistant.thinking', name: 'Retained thinking', parent: 'assistant' },
    'tool.read': { id: 'tool.read', name: 'Source files & file reads', parent: 'tool' },
    'tool.edit': { id: 'tool.edit', name: 'File edit results', parent: 'tool' },
    'tool.terminal.test': { id: 'tool.terminal.test', name: 'Test logs', parent: 'tool.terminal' },
    'tool.terminal.build': { id: 'tool.terminal.build', name: 'Build, lint & typecheck logs', parent: 'tool.terminal' },
    'tool.terminal.git_diff': { id: 'tool.terminal.git_diff', name: 'Git diffs', parent: 'tool.terminal' },
    'tool.terminal.search': { id: 'tool.terminal.search', name: 'Shell searches & listings', parent: 'tool.terminal' },
    'tool.terminal.other': { id: 'tool.terminal.other', name: 'Other terminal output', parent: 'tool.terminal' },
    'tool.search': { id: 'tool.search', name: 'Search results (Grep/Glob)', parent: 'tool' },
    'tool.web': { id: 'tool.web', name: 'Web content', parent: 'tool' },
    'tool.mcp': { id: 'tool.mcp', name: 'MCP tool results', parent: 'tool' },
    'tool.subagent': { id: 'tool.subagent', name: 'Subagent results', parent: 'tool' },
    'tool.skill': { id: 'tool.skill', name: 'Skills', parent: 'tool' },
    'tool.other': { id: 'tool.other', name: 'Other tool results', parent: 'tool' },
    injected: { id: 'injected', name: 'Injected context' },
    compaction: { id: 'compaction', name: 'Compaction summaries' },
    unattributed: { id: 'unattributed', name: 'Unattributed' },
};
export const CATEGORY_IDS = Object.keys(CATEGORIES);
export function categoryName(id) {
    return CATEGORIES[id]?.name ?? PARENTS[id] ?? id;
}
/** Roll leaf values up into a two-level view: top-level groups with their children. */
export function rollup(values) {
    const groups = new Map();
    for (const id of CATEGORY_IDS) {
        const v = values[id] ?? 0;
        if (!v)
            continue;
        const top = id.startsWith('tool.terminal') ? 'tool.terminal' : id.includes('.') ? id.split('.')[0] : id;
        const g = groups.get(top) ?? { id: top, name: categoryName(top), value: 0, children: [] };
        g.value += v;
        if (top !== id)
            g.children.push({ id, name: CATEGORIES[id].name, value: v });
        groups.set(top, g);
    }
    return [...groups.values()].sort((a, b) => b.value - a.value);
}
