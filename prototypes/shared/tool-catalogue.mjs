// Tools Token Ferret may suggest when a session's own numbers show the problem the tool targets.
// A small, vetted list: each entry names what it fixes, links to its official repository, and labels its
// savings as the project's own claim. Checked 2026-12-18; review before shipping, since these move fast.
//
// fixes: 'overhead'  the fixed prompt (system prompt, tool definitions, instructions) on every request
//        'rereads'   whole files read again and again
//        'output'    very large command or tool output landing in context
export const TOOLS = [
  {
    id: 'pi',
    name: 'Pi',
    url: 'https://github.com/earendil-works/pi',
    fixes: ['overhead'],
    what: 'A minimal terminal coding agent: four tools (read, write, edit, bash) and a very small system prompt.',
    claim: 'Write-ups report its system prompt plus tool definitions at under 1,000 tokens, against roughly 10,000 for Claude Code (third-party estimates).',
    tradeoff: 'A different agent: fewer built-in features and safeguards, and you rebuild your setup there.',
  },
  {
    id: 'context-mode',
    name: 'Context Mode',
    url: 'https://github.com/mksglu/context-mode',
    fixes: ['output', 'rereads'],
    what: 'An MCP server and Claude Code plugin that keeps large tool output out of the context window and lets the model search it instead.',
    claim: 'The project claims up to 98% less context used on large outputs (its own figure).',
    tradeoff: 'Adds hooks to every tool call, one more thing that can break; Windows path handling has been reported as fragile.',
  },
  {
    id: 'lean-ctx',
    name: 'lean-ctx',
    url: 'https://github.com/yvgude/lean-ctx',
    fixes: ['rereads', 'output'],
    what: 'A shell hook and MCP server that serves compressed or partial file reads and trims command output.',
    claim: 'Its README claims 50–80% fewer tokens on eligible context (its own figure).',
    tradeoff: 'Compressed reads can leave out the detail the model needed, which costs a second read.',
  },
];

/** The tools for one kind of problem. */
export const toolsFor = (problem) => TOOLS.filter((t) => t.fixes.includes(problem));
