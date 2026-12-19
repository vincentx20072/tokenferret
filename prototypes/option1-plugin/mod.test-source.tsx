import { expect, test } from 'claude-code/testing'

// Copied into ferret-lab/hooks/ as ferret.test.tsx by prototypes/test-all.mjs while `claude plugin test` runs.

const PI = { id: 'pi', name: 'Pi', url: 'https://github.com/earendil-works/pi', what: 'A minimal terminal coding agent.', claim: 'Under 1,000 tokens (third-party estimate).', tradeoff: 'Fewer built-in safeguards.' }
const CTX = { id: 'context-mode', name: 'Context Mode', url: 'https://github.com/mksglu/context-mode', what: 'Keeps large output out of the window.', claim: 'Up to 98% less (its own figure).', tradeoff: 'Adds hooks.' }

const MODEL = {
  scope: 'session',
  demo: true,
  header: { title: 'demo-shop-frontend (feature/checkout)', lines: ['Session demo0000 · 17 Dec, 13:38 · 1h 52m'] },
  tiles: [
    { label: 'spent', value: '$8.51', tone: 'gold' },
    { label: 'wasted', value: '12% · $1.02', tone: 'warn' },
    { label: '5h limit left', value: '59%', tone: 'good' },
    { label: 'cache hits', value: '93%', tone: 'good' },
    { label: 'to fix', value: '4', tone: 'gold' },
  ],
  headline: 'Sniffed out 4 ways to save. Biggest: Trim test output (≤ $0.15).',
  sections: [
    { id: 'quota', title: 'Usage', level: 'brief', blocks: [{ kind: 'bars', rows: [{ label: '5-hour limit', ratio: 0.41, value: '41% used', note: '59% left' }] }] },
    {
      id: 'agents',
      title: 'Agents',
      level: 'brief',
      blocks: [
        {
          kind: 'tree',
          rows: [
            { depth: 0, label: 'Main agent', value: '$6.10', note: 'opus · 120 requests' },
            { depth: 1, label: 'Explorer', value: '$1.20', note: 'haiku · 30 requests', task: 'Map the auth flow', last: true },
          ],
        },
        { kind: 'hologram', whatever: true }, // a block kind this mod does not know: skipped, not a crash
      ],
    },
    { id: 'types', title: 'Token types', level: 'detail', blocks: [{ kind: 'table', columns: [{ label: 'Type' }, { label: 'Tokens', align: 'right' }], rows: [['Cache reads', '6.9M']] }] },
    {
      id: 'attribution',
      title: 'Where the money went',
      level: 'detail',
      blocks: [
        { kind: 'spark', axis: 'hours', label: 'By time of day', values: Array.from({ length: 24 }, (_, h) => h % 5) },
        { kind: 'spark', label: 'Context, request by request', values: [10, 20, 90, 40], max: 100, threshold: 0.8, marks: [2], note: 'amber past 80%' },
      ],
    },
  ],
  findings: [
    { id: 'tests', priority: 'medium', confidence: 'high', title: 'Trim test output', detected: 'The full suite ran 9 times.', savings: '≤ $0.15', savingsDetail: '≤ $0.15 this session', evidence: ['9 runs'], why: 'Logs stay in context.', actions: ['Run one test file'], tradeoffs: 'Less detail.', links: [{ label: 'RTK', url: 'https://github.com/rtk-ai/rtk' }], tools: [PI, CTX] },
    { id: 'reread', priority: 'high', confidence: 'high', title: 'Re-read files', detected: 'Files read again.', savings: '≤ $0.40', savingsDetail: '≤ $0.40', evidence: [], why: 'Repeats cost.', actions: ['Keep the file in view'], tradeoffs: '', links: [], tools: [] },
    { id: 'overhead', priority: 'low', confidence: 'medium', title: 'Trim the fixed prompt', detected: 'Large instructions.', savings: null, savingsDetail: null, evidence: [], why: 'Every request pays.', actions: ['Shorten CLAUDE.md'], tradeoffs: '', links: [], tools: [PI] },
    { id: 'fourth', priority: 'low', confidence: 'low', title: 'Fourth only', detected: 'A fourth finding.', savings: null, savingsDetail: null, evidence: [], why: 'Minor.', actions: ['Leave it'], tradeoffs: '', links: [], tools: [] },
  ],
}

const KEY = '⦿ Token Ferret · /analytics · 10:00:00'

/** Answers $.state reads as if a run had stored these values. */
function seed(on: any, values: { reports?: unknown }) {
  on('state.get', (_: unknown, e: { key: string }) => {
    const v = e.key === 'reports' ? values.reports : undefined
    return { value: v === undefined ? { value: undefined, version: 0 } : { value: { shape: `${e.key}-1`, value: v }, version: 1 } }
  })
}

test('the three commands are registered at session start', async ($, on) => {
  const names: string[] = []
  on('command.register', (_, e) => {
    names.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(names.sort()).toEqual(['analytics', 'dashboard', 'optimise'])
})

test('/analytics draws the brief sections and at most three fixes, each with its tool', async ($, on) => {
  seed(on, { reports: [{ key: KEY, kind: 'analytics', model: MODEL }] })
  const ui = await $.ui.mount({
    plugin: 'ferret-lab',
    component: 'CommandOutput',
    requestId: 'row',
    surface: 'terminal',
    props: { command: 'analytics', args: '', text: `${KEY}\n\nplain text`, isErrored: false },
  } as never)
  expect(await ui.find({ type: 'Text', text: /^USAGE$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /WHERE THE MONEY WENT/ })).toBeFalsy() // a detail section
  expect(await ui.find({ type: 'Text', text: /FIX THESE/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Trim test output/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Fourth only/ })).toBeFalsy() // only the top three
  expect(await ui.find({ type: 'Text', text: /Tools that help:/ })).toBeTruthy()
  const links = await ui.findAll({ type: 'Link' })
  expect(links.map((l: any) => l.props.href)).toContain('https://github.com/earendil-works/pi')
  expect(await ui.find({ type: 'Text', text: /\/optimise/ })).toBeTruthy()
  await ui.unmount()
})

test('a tree block draws its branches, and an unknown block kind is skipped', async ($, on) => {
  seed(on, { reports: [{ key: KEY, kind: 'analytics', model: MODEL }] })
  const ui = await $.ui.mount({
    plugin: 'ferret-lab',
    component: 'CommandOutput',
    requestId: 'row',
    surface: 'terminal',
    props: { command: 'analytics', args: '', text: `${KEY}\n\nplain text`, isErrored: false },
  } as never)
  expect(await ui.find({ type: 'Text', text: /└─/ })).toBeTruthy() // the last subagent
  expect(await ui.find({ type: 'Text', text: /Explorer/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /“Map the auth flow”/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /AGENTS/ })).toBeTruthy() // the rest of the section still drew
  await ui.unmount()
})

test('/optimise lays out every finding in full with its tools, and the detail sections only', async ($, on) => {
  const key = '⦿ Token Ferret · /optimise · 10:00:00'
  seed(on, { reports: [{ key, kind: 'optimise', model: MODEL }] })
  const ui = await $.ui.mount({
    plugin: 'ferret-lab',
    component: 'CommandOutput',
    requestId: 'row',
    surface: 'desktop',
    props: { command: 'optimise', args: '', text: `${key}\n\nplain text`, isErrored: false },
  } as never)
  expect(await ui.find({ type: 'Text', text: /Why it costs you/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Run one test file/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Fourth only/ })).toBeTruthy() // every finding, not three
  expect(await ui.find({ type: 'Text', text: /Tools that help/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Fewer built-in safeguards/ })).toBeTruthy()
  const links = await ui.findAll({ type: 'Link' })
  expect(links.map((l: any) => l.props.href)).toContain('https://github.com/mksglu/context-mode')
  expect(await ui.find({ type: 'Text', text: /WHERE THE MONEY WENT/ })).toBeTruthy() // a detail section
  expect(await ui.find({ type: 'Text', text: /^USAGE$/ })).toBeFalsy() // a brief one is not in /optimise
  await ui.unmount()
})

test('/dashboard starts the portal, brings the popup up, and gives a link with no band', async ($, on) => {
  const spawned: string[][] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.sleep', () => new Promise(() => {})) // the dashboard's 15 s give-up never fires: the URL arrives first
  on('ui.toast', () => ({ value: undefined }))
  // A stand-in child: one line of output that names the portal, then it ends.
  on('process.spawn', async function* (_: unknown, e: { argv: string[] }) {
    spawned.push(e.argv)
    yield { stream: 'stdout', text: 'Portal: http://127.0.0.1:4100/?t=abc\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const out = await $.command.run({ command: 'dashboard', args: '' })
  expect(out.text).toContain('Your dashboard is ready: http://127.0.0.1:4100/?t=abc')
  expect(out.text).not.toContain('Click me')
  const popup = spawned.find(a => a.some(x => x.endsWith('popup.mjs')))
  expect(popup).toBeTruthy()
  expect(popup).toContain('--dashboard')
  expect(popup).toContain('http://127.0.0.1:4100/?t=abc')
})
