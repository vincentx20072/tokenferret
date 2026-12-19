// SIMULATED data for demos when no real session is wanted. Every number here is made up; nothing is
// read from disk. Shaped like TokenFerret's SessionAnalytics (the fields the prototypes use), and
// labelled `source: 'simulated'` wherever it is shown.

const NOW = Date.UTC(2026, 11, 17, 15, 30);
const MIN = 60_000;

// A context window that grows, is compacted once, and grows again.
const series = [];
const seriesTimes = [];
for (let i = 0; i < 120; i++) {
  const t = i < 74 ? 18_000 + i * 2_150 + (i % 7) * 900 : 42_000 + (i - 74) * 1_900 + (i % 5) * 700;
  series.push(t);
  seriesTimes.push(NOW - (120 - i) * 0.9 * MIN);
}
const hitSeries = series.map((_, i) => (i === 0 ? 0 : i === 74 ? 0.31 : Math.min(0.99, 0.86 + ((i * 37) % 13) / 100)));

const cat = (introduced, cumulative, cost) => ({
  introduced,
  current: Math.round(introduced * 0.8),
  cumulative,
  cacheRead: Math.round(cumulative * 0.93),
  cacheWrite: Math.round(cumulative * 0.05),
  uncached: Math.round(cumulative * 0.02),
  cost,
  items: Math.max(1, Math.round(introduced / 2400)),
});

export const SIMULATED_ANALYTICS = {
  generatedAt: NOW,
  simulated: true,
  session: {
    id: 'demo0000-0000-4000-8000-000000000000',
    agent: 'claude-code',
    project: 'demo-shop-frontend',
    cwd: '/home/demo/demo-shop-frontend',
    gitBranch: 'feature/checkout',
    versions: ['2.1.352'],
    start: NOW - 112 * MIN,
    end: NOW,
    durationMs: 112 * MIN,
    activeMs: 71 * MIN,
    requests: 120,
    mainRequests: 104,
    userPrompts: 23,
    toolCalls: 187,
    toolCallsByName: { Read: 61, Edit: 34, Bash: 48, Grep: 22, Glob: 9, Task: 3, WebFetch: 2, Write: 8 },
    subagentCalls: 3,
    subagentRequests: 16,
    compactions: 1,
    modelSwitches: 0,
    malformedLines: 0,
    duplicateLines: 0,
    apiErrors: 1,
  },
  usage: { input: 41_200, cacheRead: 6_920_000, cacheWrite5m: 388_000, cacheWrite1h: 0, output: 96_400 },
  cost: { input: 0.21, cacheRead: 3.46, cacheWrite: 2.43, output: 2.41, serverTools: 0, total: 8.51, noCacheTotal: 39.68, priced: true },
  unpricedModels: [],
  inherited: [],
  models: [
    { model: 'claude-opus-5-5', displayName: 'Opus 5.5', requests: 104, usage: { input: 36_000, cacheRead: 6_400_000, cacheWrite5m: 352_000, cacheWrite1h: 0, output: 88_000 }, cost: 8.02, priced: true },
    { model: 'claude-haiku-5-5', displayName: 'Haiku 5.5', requests: 16, usage: { input: 5_200, cacheRead: 520_000, cacheWrite5m: 36_000, cacheWrite1h: 0, output: 8_400 }, cost: 0.49, priced: true },
  ],
  threads: [
    { id: 'main', label: 'Main', isSubagent: false, requests: 104, usage: { input: 36_000, cacheRead: 6_400_000, cacheWrite5m: 352_000, cacheWrite1h: 0, output: 88_000 }, cost: 8.02, models: ['claude-opus-5-5'], promptTokens: 0 },
    { id: 'sub-1', label: 'Explore', isSubagent: true, requests: 16, usage: { input: 5_200, cacheRead: 520_000, cacheWrite5m: 36_000, cacheWrite1h: 0, output: 8_400 }, cost: 0.49, models: ['claude-haiku-5-5'], promptTokens: 0 },
  ],
  rates: { tokensPerMinute: 105_700, costPerMinute: 0.12, costPerPrompt: 0.37 },
  attribution: {
    categories: {
      system: cat(19_800, 2_310_000, 1.21),
      instructions: cat(6_400, 742_000, 0.39),
      user: cat(4_100, 251_000, 0.13),
      'assistant.text': cat(22_600, 1_120_000, 0.61),
      'assistant.thinking': cat(3_100, 92_000, 0.05),
      'tool.read': cat(48_300, 1_640_000, 0.92),
      'tool.edit': cat(9_800, 302_000, 0.17),
      'tool.terminal.test': cat(14_900, 520_000, 0.31),
      'tool.terminal.build': cat(6_100, 188_000, 0.11),
      'tool.terminal.git_diff': cat(3_900, 96_000, 0.06),
      'tool.terminal.search': cat(2_400, 61_000, 0.04),
      'tool.terminal.other': cat(1_800, 44_000, 0.03),
      'tool.search': cat(5_600, 171_000, 0.1),
      'tool.web': cat(7_200, 104_000, 0.07),
      'tool.mcp': cat(0, 0, 0),
      'tool.subagent': cat(3_300, 62_000, 0.04),
      'tool.skill': cat(0, 0, 0),
      'tool.other': cat(600, 9_000, 0.01),
      injected: cat(2_200, 58_000, 0.04),
      compaction: cat(9_400, 268_000, 0.15),
      unattributed: cat(1_100, 24_000, 0.02),
    },
    outputCost: 2.41,
    totalPrompt: 7_349_200,
    calibratedShare: 0.91,
    baselineSource: 'snapshot',
    baseline: [{ label: 'System prompt', tokens: 2_900 }, { label: 'Built-in tool definitions', tokens: 14_600 }, { label: 'MCP tool definitions (12 tools)', tokens: 6_100 }, { label: 'CLAUDE.md and memory', tokens: 3_400 }],
  },
  items: [],
  hotspots: [
    { key: 'read:src/checkout/CheckoutForm.tsx', name: 'src/checkout/CheckoutForm.tsx', tool: 'Read', category: 'tool.read', occurrences: 7, originalTokens: 9_800, cumulativeTokens: 412_000, shareOfInput: 0.056, cost: 0.23, amplification: 42, avgLifetime: 41, largestSingle: 9_800 },
    { key: 'bash:npm test', name: 'npm test (full suite)', tool: 'Bash', category: 'tool.terminal.test', occurrences: 9, originalTokens: 14_900, cumulativeTokens: 388_000, shareOfInput: 0.053, cost: 0.22, amplification: 26, avgLifetime: 29, largestSingle: 4_100 },
    { key: 'read:package-lock.json', name: 'package-lock.json', tool: 'Read', category: 'tool.read', occurrences: 1, originalTokens: 18_200, cumulativeTokens: 301_000, shareOfInput: 0.041, cost: 0.17, amplification: 16, avgLifetime: 16, largestSingle: 18_200 },
    { key: 'web:docs', name: 'Payment provider API docs', tool: 'WebFetch', category: 'tool.web', occurrences: 2, originalTokens: 7_200, cumulativeTokens: 104_000, shareOfInput: 0.014, cost: 0.07, amplification: 14, avgLifetime: 18, largestSingle: 5_300 },
  ],
  repeatedReads: [{ path: 'src/checkout/CheckoutForm.tsx', label: 'src/checkout/CheckoutForm.tsx', reads: 7, unchangedReads: 4, afterCompactionReads: 1, changedReads: 2, redundantTokens: 39_000, redundantCumulative: 210_000, redundantCost: 0.12 }],
  context: {
    windowSize: 200_000,
    windowSource: 'model default',
    current: series[series.length - 1],
    peak: Math.max(...series),
    peakAt: seriesTimes[73],
    series,
    seriesTimes,
    compactions: [{ timestamp: seriesTimes[74], thread: 'main', trigger: 'auto', preTokens: series[73], postTokens: series[74] }],
    growthPerRequest: 2_050,
    shrinkEvents: 1,
    composition: {},
  },
  cache: {
    read: 6_920_000,
    write5m: 388_000,
    write1h: 0,
    uncached: 41_200,
    hitRatio: 0.941,
    actualInputCost: 6.1,
    noCacheInputCost: 37.27,
    savings: 31.17,
    rebuilds: [{ requestIndex: 74, timestamp: seriesTimes[74], thread: 'main', rebuiltTokens: 42_000, likelyCause: 'compaction (the conversation was summarised)', evidence: 'strong' }],
    hitSeries,
    firstHalfUncachedShare: 0.04,
    secondHalfUncachedShare: 0.07,
  },
  notes: ['Simulated data: every number in this report is made up for the demo.'],
};

/** Made-up results of waste.mjs for the demo session: what bought nothing, what could be leaner, the agents. */
const T = (i) => seriesTimes[Math.min(seriesTimes.length - 1, i)];
const w = (kind, where, count, cost, tokens, a, b, extra = {}) => ({ kind, where, count, cost, tokens, first: T(a), last: T(b), thread: 'main', ...extra });
export const SIMULATED_WASTE = {
  wasted: [
    w('idle-rebuild', 'cache rebuilt after an idle gap', 2, 0.6, 96_000, 31, 88),
    w('wasted-writes', 'cache writes never read back', 1, 0.36, 58_000, 0, 0, { first: null, last: 0 }),
    w('error-loop', 'npm test -- checkout', 5, 0.22, 21_000, 40, 46, { passed: true }),
    w('reread', 'src/checkout/CheckoutForm.tsx', 4, 0.21, 39_000, 20, 70),
    w('unused-mcp', 'figma', 1, 0.13, 3_050, 0, 0, { first: null, last: 0, confidence: 'low' }),
    w('repeat-command', 'npm test (full suite)', 2, 0.09, 8_200, 52, 61, { tool: 'Bash' }),
    w('interrupted', 'replies you stopped (Esc)', 1, 0.09, 0, 64, 64),
    w('failed-edit', 'src/checkout/CheckoutForm.tsx', 2, 0.05, 0, 44, 45),
    w('compaction-reread', 'src/checkout/api.ts', 1, 0.04, 6_200, 76, 76),
    w('refetch', 'Payment provider API docs', 1, 0.03, 5_300, 58, 58, { tool: 'WebFetch' }),
  ],
  leaner: [
    w('overhead', 'system prompt and tool definitions on every request', 104, 1.41, 27_000, 0, 0, { first: null, last: 0 }),
    w('model-fit', 'lookups (reads and searches) on the main model', 23, 0.48, 610_000, 3, 99),
    w('big-result', 'package-lock.json', 1, 0.17, 18_200, 12, 12, { tool: 'Read' }),
    w('big-result', 'npm test (full suite)', 1, 0.11, 14_900, 52, 52, { tool: 'Bash' }),
    w('correction', '“no, keep the old validation and just…”', 1, 0.12, 0, 66, 66, { confidence: 'low' }),
  ],
  agents: {
    nodes: [
      { id: 'main', parent: null, name: 'Main thread', task: null, model: 'opus-5-5', requests: 104, cost: 8.02, startTokens: 27_000, toolCalls: 171, errors: 6, start: T(0), end: T(103) },
      { id: 'a1', parent: 'main', name: 'Explore', task: 'Find every checkout test', model: 'haiku-5-5', requests: 6, cost: 0.21, startTokens: 22_000, toolCalls: 9, errors: 0, start: T(14), end: T(18) },
      { id: 'a2', parent: 'main', name: 'general-purpose', task: 'Check the payment provider docs', model: 'haiku-5-5', requests: 5, cost: 0.16, startTokens: 20_000, toolCalls: 4, errors: 0, start: T(56), end: T(59) },
      { id: 'a3', parent: 'main', name: 'code-reviewer', task: 'Review the checkout changes', model: 'haiku-5-5', requests: 5, cost: 0.12, startTokens: 19_000, toolCalls: 7, errors: 1, start: T(90), end: T(99), slowest: true },
    ],
    handoff: { reports: 3, tokens: 7_400, cost: 0.18 },
    shared: [{ where: 'src/checkout/CheckoutForm.tsx', agents: 2, cost: 0.06 }],
    sharedCost: 0.06,
  },
  scanned: { interrupted: 1, prompts: 23 },
};

/** Made-up values for the extra measurements in metrics.mjs, consistent with the session above. */
export const SIMULATED_EXTRAS = {
  types: { input: { tokens: 41_200, cost: 0.21 }, cacheWrite5m: { tokens: 388_000, cost: 2.43 }, cacheWrite1h: { tokens: 0, cost: 0 }, cacheRead: { tokens: 6_920_000, cost: 3.46 }, output: { tokens: 96_400, cost: 2.41 } },
  thinkingTokens: 31_000,
  cache: { wastedTokens: 58_000, wastedCost: 0.36, writeTokens: 388_000, expiryRebuilds: 2, expiryTokens: 96_000, expiryCost: 0.6 },
  context: { earlyRequestCost: 0.031, lateRequestCost: 0.094, overhead: [{ label: 'System prompt', tokens: 2_900 }, { label: 'Built-in tool definitions', tokens: 14_600 }, { label: 'MCP tool definitions (12 tools)', tokens: 6_100 }, { label: 'CLAUDE.md and memory', tokens: 3_400 }], overheadTokens: 27_000, overheadCost: 1.41, requests: 104 },
  outcomes: { commits: 3, linesAdded: 412, linesRemoved: 167, filesChanged: 14, tasksDone: 6 },
  waste: { failed: 7, retried: 5, failedByTool: { Bash: 5, Edit: 2 }, apiErrors: 1, large: [{ label: 'package-lock.json', tool: 'Read', tokens: 18_200 }, { label: 'npm test (full suite)', tool: 'Bash', tokens: 14_900 }], largeCount: 2, unusedMcp: ['figma'], loadedMcp: 2, mcpToolTokens: 6_100 },
  subagents: { count: 3, startTokens: 61_000, cost: 0.49, requests: 16 },
  byTool: { Read: { cost: 1.62, tokens: 2_900_000, calls: 61 }, Bash: { cost: 1.31, tokens: 2_300_000, calls: 48 }, Edit: { cost: 0.41, tokens: 700_000, calls: 34 }, Grep: { cost: 0.22, tokens: 380_000, calls: 22 }, WebFetch: { cost: 0.12, tokens: 104_000, calls: 2 } },
  byHour: Array.from({ length: 24 }, (_, h) => ({ cost: h >= 9 && h <= 11 ? 2.1 + (h - 9) * 0.3 : h === 14 ? 1.2 : 0, requests: h >= 9 && h <= 11 ? 35 : h === 14 ? 15 : 0 })),
  wasteScan: SIMULATED_WASTE,
};

export const SIMULATED_RECOMMENDATIONS = [
  {
    id: 'demo-large-file-rereads', title: 'Stop re-reading CheckoutForm.tsx', priority: 'high', confidence: 'high', impact: 'high',
    detected: 'The same 9.8k-token file was read 7 times and stayed in context for about 41 requests each time.',
    evidence: ['7 full reads of src/checkout/CheckoutForm.tsx', '412k tokens of cache reads attributed to it'],
    why: 'Every read adds the whole file to the context again, and each later request pays to read it from the cache.',
    actions: ['Ask for the function you need, or read a line range', 'Split the component so edits touch smaller files'],
    savings: 'about $0.20 a session', tradeoffs: 'Smaller reads need more precise prompts.', links: [], score: 0.9,
  },
  {
    id: 'demo-test-output', title: 'Trim test output', priority: 'medium', confidence: 'high', impact: 'medium',
    detected: 'The full test suite ran 9 times and its log stayed in context.',
    evidence: ['9 runs of npm test, 14.9k tokens of logs'],
    why: 'Passing tests produce long logs the model rarely needs.',
    actions: ['Run only the affected test file', 'Use a reporter that prints failures only'],
    savings: 'about $0.15 a session', tradeoffs: 'You see less detail when tests pass.', links: [], score: 0.7,
  },
  {
    id: 'demo-lockfile', title: 'Keep lock files out of context', priority: 'low', confidence: 'medium', impact: 'low',
    detected: 'package-lock.json (18.2k tokens) was read once.',
    evidence: ['1 read of package-lock.json'],
    why: 'Lock files are large and rarely useful to the model.',
    actions: ['Add package-lock.json to a deny list in .claude/settings.json'],
    savings: 'about $0.17 when it happens', tradeoffs: 'None.', links: [], score: 0.4,
  },
];

/** Thirty days of made-up sessions for trend charts, newest first. */
export function simulatedHistory() {
  const rows = [];
  const projects = ['demo-shop-frontend', 'demo-api', 'demo-shop-frontend', 'demo-docs-site'];
  for (let d = 0; d < 30; d++) {
    const perDay = (d * 7) % 3 === 0 ? 1 : (d % 4) + 1;
    for (let k = 0; k < perDay; k++) {
      const end = NOW - d * 24 * 60 * MIN - k * 150 * MIN;
      const requests = 30 + ((d * 13 + k * 29) % 140);
      const hit = 0.78 + ((d * 17 + k * 11) % 20) / 100;
      const cost = +(requests * (0.04 + ((d + k) % 5) * 0.012) * (1.4 - hit)).toFixed(2);
      rows.push({
        sessionId: `demo${String(d).padStart(2, '0')}${k}-sim`,
        project: projects[(d + k) % projects.length],
        start: end - requests * 0.8 * MIN,
        end,
        requests,
        tokens: requests * (52_000 + ((d * 7 + k) % 9) * 6_000),
        cost,
        cacheHit: +hit.toFixed(3),
        findings: (d + k) % 4,
      });
    }
  }
  return rows;
}
