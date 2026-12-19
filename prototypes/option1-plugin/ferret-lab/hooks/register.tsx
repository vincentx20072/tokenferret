// PROTOTYPE (Option 1): Token Ferret inside Claude Code, as a mod.
//
//   /analytics [demo|last n|<session id>]  the brief: usage, waste, context window, agents, and the top
//                                          three fixes, each with a tool that may help
//   /optimise  [same]                      every finding in full (with its tools), then the detail sections
//   /dashboard [demo]                      starts the analytics and optimisation portal (Option 3), opens the
//                                          desktop ferret popup beside it, and links the portal in the row
//
// The ferret lives on the desktop only: report.mjs brings its popup up itself, and /dashboard starts it
// with the portal's link. Nothing here draws a ferret. The analysis is the production engine run by node in
// a child process (../report.mjs). Nothing here calls a model, and every command's output is display-only,
// so the transcript the model reads does not grow.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { FerretReport, ReportBlock, ReportFinding, ReportModel, ReportSection, ReportTool, Tone, TreeRow } from '../types'

const reports = atom({ plugin: 'ferret-lab', key: 'reports' } as const, [] as FerretReport[], { shape: 'reports-1' })

const INK = {
  gold: '#e8aa28',
  cream: '#f3d9b1',
  good: '#7bc47f',
  warn: '#e6a046',
  bad: '#dc5a50',
  blue: '#788cdc',
  border: '#6e5446',
  track: '#4a4442',
}
const PRIORITY = {
  high: { mark: '▲', colour: INK.bad },
  medium: { mark: '◆', colour: INK.warn },
  low: { mark: '▽', colour: INK.blue },
}
const toneColour = (t?: Tone): string | undefined => (t && t !== 'plain' && t !== 'dim' ? INK[t] : undefined)

let busy = false
let sessionCwd = ''
let dashboard: { url: string; stop: () => void } | null = null
let dashboardStarting = false

// ---- Running the report -------------------------------------------------------------------------

type ReportAnswer = { ok: boolean; model?: ReportModel; markdown?: string; error?: string }

const MAX_OUTPUT = 4_000_000 // characters of report output read from the child
const REPORT_TIMEOUT_MS = 120_000

/** Runs ../report.mjs --json and returns its answer. node runs from the mod's own folder. */
async function runReport($: EngineInterface, extra: string[]): Promise<ReportAnswer> {
  let stdout = ''
  const child = $.process.spawn({
    argv: ['node', `${$.plugin.root}/../report.mjs`, '--json', ...(sessionCwd ? ['--cwd', sessionCwd] : []), ...extra],
    cwd: $.plugin.root,
  })
  const watchdog = $.clock.after(REPORT_TIMEOUT_MS, () => void child.return(undefined as never))
  try {
    for await (const piece of child) {
      if (piece.stream === 'stdout' && stdout.length < MAX_OUTPUT) stdout += piece.text
    }
  } catch (err) {
    return { ok: false, error: `Could not start node: ${String((err as Error)?.message ?? err)}` }
  } finally {
    watchdog.cancel()
  }
  try {
    return JSON.parse(stdout) as ReportAnswer
  } catch {
    return { ok: false, error: stdout ? 'The report could not be read.' : 'The report stopped without an answer (it may have timed out).' }
  }
}

/** /analytics and /optimise arguments: demo, fail, last [n], or a session id. */
async function argsFor($: EngineInterface, raw: string): Promise<string[]> {
  const words = raw.toLowerCase().split(/\s+/).filter(Boolean)
  const out: string[] = []
  if (words.includes('demo')) out.push('--simulate')
  if (words.includes('fail')) out.push('--fail')
  const last = words.indexOf('last')
  if (last >= 0) out.push('--last', String(Math.min(50, Math.max(2, Number(words[last + 1]) || 10))))
  const id = words.find(w => /^[0-9a-f][0-9a-f-]{3,63}$/.test(w))
  if (id) out.push('--session', id)
  else if (last < 0 && !words.includes('demo')) {
    // This session: its id is its transcript's file name.
    try {
      const info = await $.session.info()
      const own = /([0-9a-f-]{36})\.jsonl$/i.exec(info.transcriptPath)?.[1]
      if (own) out.push('--session', own)
    } catch {
      /* the latest session for this folder, then */
    }
  }
  return out
}

async function runCommand($: EngineInterface, kind: 'analytics' | 'optimise', raw: string) {
  if (busy) return { text: 'Token Ferret is already sniffing. One moment.', isTextDisplayOnly: true as const }
  busy = true
  try {
    const extra = await argsFor($, raw)
    if (kind === 'optimise') extra.push('--optimise')
    $.ui.toast(kind === 'optimise' ? 'Token Ferret is sniffing out what to fix…' : 'Token Ferret is sniffing…')
    const answer = await runReport($, extra)
    if (answer.ok && answer.model) {
      const time = new Date().toTimeString().slice(0, 8)
      const key = `⦿ Token Ferret · /${kind} · ${time}`
      const record: FerretReport = { key, kind, model: answer.model }
      await update($, reports, (list): FerretReport[] => [...list.filter(r => r.key !== key), record].slice(-6))
      return { text: `${key}\n\n${answer.markdown ?? answer.model.headline}`, isTextDisplayOnly: true as const }
    }
    return { text: `Token Ferret could not finish: ${answer.error ?? 'Something went wrong.'}`, isTextDisplayOnly: true as const }
  } finally {
    busy = false
  }
}

// ---- The dashboard ------------------------------------------------------------------------------

async function startDashboard($: EngineInterface, demo: boolean): Promise<string> {
  if (dashboard) return dashboard.url
  if (dashboardStarting) return ''
  dashboardStarting = true
  let resolveUrl: (url: string) => void = () => {}
  const found = new Promise<string>(resolve => (resolveUrl = resolve))
  void (async () => {
    let seen = ''
    // The server ends with this session (an unload ends the loop, and so the child), or after 30
    // idle minutes, whichever comes first.
    const server = $.process.spawn({
      argv: ['node', `${$.plugin.root}/../../option3-dashboard/server.mjs`, ...(sessionCwd ? ['--cwd', sessionCwd] : []), ...(demo ? ['--simulate'] : [])],
      cwd: $.plugin.root,
    })
    try {
      for await (const piece of server) {
        if (dashboard || seen.length > 10_000) continue
        seen += piece.text
        const url = /https?:\/\/127\.0\.0\.1:\d+\/\?t=[\w-]+/.exec(seen)?.[0]
        if (url) {
          dashboard = { url, stop: () => void server.return(undefined as never) }
          dashboardStarting = false
          resolveUrl(url)
        }
      }
    } catch {
      /* reported below */
    }
    dashboard = null
    dashboardStarting = false
    resolveUrl('')
  })()
  return Promise.race([found, $.clock.sleep(15_000).then(() => dashboard?.url ?? '')])
}

/**
 * The desktop ferret popup, pointed at the portal. Fire-and-forget: a child lives only as long as its
 * loop, so the loop is drained in the background and the popup runs until it is closed.
 */
function openPopup($: EngineInterface, url: string) {
  const popup = $.process.spawn({ argv: ['node', `${$.plugin.root}/../../option4-companion/popup.mjs`, '--dashboard', url], cwd: $.plugin.root })
  void (async () => {
    try {
      for await (const _ of popup) {
        /* the popup is up until it is closed */
      }
    } catch {
      /* the popup is optional: the link is in the row either way */
    }
  })()
}

// ---- Drawing the report -------------------------------------------------------------------------

type Table = ReturnType<EngineInterface['ui']['resolve']>
const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']
const SPARK = '▁▂▃▄▅▆▇█'

function barText(ratio: number, width: number): [string, string] {
  const r = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const full = Math.floor(r * width)
  const part = full < width ? (EIGHTHS[Math.round((r * width - full) * 8)] ?? '') : ''
  return ['█'.repeat(full) + part, '░'.repeat(Math.max(0, width - full - (part ? 1 : 0)))]
}

/**
 * The spark's columns: each one the highest value it covers (and which values those are). With fewer
 * values than columns each value is stretched across several, so the chart fills the width.
 */
function sparkCells(values: number[], columns: number): { v: number; span: number[] }[] {
  const n = Math.max(1, columns)
  const len = values.length
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * len) / n)
    const to = Math.max(from + 1, Math.floor(((i + 1) * len) / n))
    const span = Array.from({ length: Math.min(to, len) - from }, (_, k) => from + k)
    return { v: Math.max(...span.map(k => values[k] ?? 0)), span }
  })
}

const longest = (xs: string[], cap: number) => Math.min(cap, Math.max(0, ...xs.map(x => x.length)) + 2)

function drawSpark(t: Table, b: Extract<ReportBlock, { kind: 'spark' }>, width: number) {
  const { Box, Text } = t
  const values = (b.values ?? []).map(v => (Number.isFinite(v) ? Math.max(0, v) : 0))
  if (!values.length) return null
  const hours = b.axis === 'hours'
  const cells = sparkCells(values, hours ? 24 : Math.max(10, width))
  const top = Math.max(...cells.map(c => c.v))
  const scale = b.max && b.max > 0 ? b.max : top || 1
  const warnAt = typeof b.threshold === 'number' ? b.threshold * scale : Infinity
  const marked = new Set(b.marks ?? [])
  const repeat = hours ? 3 : 1 // each hour is three columns wide
  const chars: { ch: string; warn: boolean; mark: boolean }[] = []
  for (const c of cells) {
    const ch = c.v <= 0 ? ' ' : (SPARK[Math.min(7, Math.floor((Math.min(c.v, scale) / scale) * 7.999))] ?? ' ')
    const warn = c.v > 0 && c.v >= warnAt
    const mark = c.span.some(k => marked.has(k))
    for (let r = 0; r < repeat; r++) chars.push({ ch, warn, mark: mark && r === 0 })
  }
  const runs: { text: string; warn: boolean }[] = []
  for (const c of chars) {
    const last = runs[runs.length - 1]
    if (last && last.warn === c.warn) last.text += c.ch
    else runs.push({ text: c.ch, warn: c.warn })
  }
  const markLine = chars.map(c => (c.mark ? '▲' : ' ')).join('').trimEnd()
  const axis = Array.from({ length: 24 }, (_, h) => (h % 3 === 0 ? String(h).padStart(2, '0').padEnd(3) : '   ')).join('')
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>{b.label}</Text>
      <Box flexDirection="row">
        {runs.map(r => (
          <Text color={r.warn ? INK.warn : INK.gold}>{r.text}</Text>
        ))}
      </Box>
      {markLine ? <Text color={INK.bad}>{markLine}</Text> : null}
      {hours ? <Text dimColor>{axis}</Text> : null}
      {b.note ? <Text dimColor>{b.note}</Text> : null}
    </Box>
  )
}

function drawTree(t: Table, rows: TreeRow[]) {
  const { Box, Text } = t
  const lw = longest(rows.map(r => ' '.repeat(r.depth ? 3 : 0) + r.label), 40)
  const vw = longest(rows.map(r => r.value), 14)
  return (
    <Box flexDirection="column">
      {rows.map(r => (
        <Box flexDirection="column">
          <Box flexDirection="row">
            <Box width={lw} flexShrink={0} flexDirection="row">
              <Text dimColor>{r.depth ? (r.last ? '└─ ' : '├─ ') : ''}</Text>
              <Text bold={r.depth === 0} wrap="truncate-end">
                {r.label}
              </Text>
            </Box>
            <Box width={vw} flexShrink={0} justifyContent="flex-end">
              <Text bold color={toneColour(r.tone)}>
                {r.value}
              </Text>
            </Box>
            <Box marginLeft={2}>
              <Text dimColor wrap="truncate-end">
                {r.note ?? ''}
              </Text>
            </Box>
          </Box>
          {r.task ? (
            <Box paddingLeft={r.depth ? 5 : 2}>
              <Text dimColor>“{r.task}”</Text>
            </Box>
          ) : null}
        </Box>
      ))}
    </Box>
  )
}

/** One block of a section. Unknown kinds draw nothing: a newer engine's block never breaks an older mod. */
function drawBlock(t: Table, b: ReportBlock, width: number): RenderChildren | null {
  if (!b || typeof b !== 'object') return null
  const { Box, Text } = t
  switch (b.kind) {
    case 'subhead':
      return (
        <Box marginTop={1}>
          <Text color={INK.cream} bold>
            ▸ {b.text}
          </Text>
        </Box>
      )
    case 'text':
      return <Text dimColor={b.tone === 'dim'} color={toneColour(b.tone)}>{b.text}</Text>
    case 'kv': {
      const lw = longest(b.rows.map(r => r.label), 30)
      const vw = longest(b.rows.map(r => r.value), 18)
      return (
        <Box flexDirection="column">
          {b.rows.map(r => (
            <Box flexDirection="row">
              <Box width={lw} flexShrink={0}>
                <Text dimColor>{r.label}</Text>
              </Box>
              <Box width={vw} flexShrink={0}>
                <Text bold color={toneColour(r.tone)} dimColor={r.tone === 'dim'}>
                  {r.value}
                </Text>
              </Box>
              <Text dimColor wrap="truncate-end">
                {r.note ?? ''}
              </Text>
            </Box>
          ))}
        </Box>
      )
    }
    case 'bars': {
      const lw = longest(b.rows.map(r => r.label), 26)
      const vw = longest(b.rows.map(r => r.value), 12)
      const bw = Math.max(8, Math.min(24, width - lw - vw - 26))
      return (
        <Box flexDirection="column">
          {b.rows.map(r => {
            const [fill, rest] = barText(r.ratio, bw)
            return (
              <Box flexDirection="row">
                <Box width={lw} flexShrink={0}>
                  <Text wrap="truncate-end">{r.label}</Text>
                </Box>
                <Text color={toneColour(r.tone) ?? INK.gold}>{fill}</Text>
                <Text color={INK.track}>{rest}</Text>
                <Box width={vw} flexShrink={0} justifyContent="flex-end">
                  <Text bold>{r.value}</Text>
                </Box>
                <Box marginLeft={2}>
                  <Text dimColor wrap="truncate-end">
                    {r.note ?? ''}
                  </Text>
                </Box>
              </Box>
            )
          })}
        </Box>
      )
    }
    case 'table': {
      const widths = b.columns.map((c, i) => Math.max(c.label.length, ...b.rows.map(r => String(r[i] ?? '').length)) + 2)
      const cell = (text: string, i: number, head: boolean, tone?: Tone) => (
        <Box width={widths[i]} flexShrink={0} justifyContent={b.columns[i]?.align === 'right' ? 'flex-end' : 'flex-start'} paddingRight={b.columns[i]?.align === 'right' ? 2 : 0}>
          <Text dimColor={head || (i > 0 && b.columns[i]?.align !== 'right')} bold={!head && b.columns[i]?.align === 'right'} color={!head && i === 0 ? toneColour(tone) : undefined} wrap="truncate-end">
            {text}
          </Text>
        </Box>
      )
      return (
        <Box flexDirection="column">
          <Box flexDirection="row">{b.columns.map((c, i) => cell(c.label, i, true))}</Box>
          {b.rows.map((r, ri) => (
            <Box flexDirection="row">{r.map((c, i) => cell(String(c ?? ''), i, false, b.tones?.[ri]))}</Box>
          ))}
        </Box>
      )
    }
    case 'spark':
      return drawSpark(t, b, width)
    case 'tree':
      return drawTree(t, b.rows ?? [])
    default:
      return null
  }
}

function panel(t: Table, title: string, hint: string | undefined, width: number, body: RenderChildren[]) {
  const { Box, Text } = t
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={INK.border} paddingX={1} width={width}>
      <Box flexDirection="row" gap={1}>
        <Text color={INK.gold} bold>
          {title}
        </Text>
        {hint ? <Text dimColor>{hint}</Text> : null}
      </Box>
      {body}
    </Box>
  )
}

/** A section as a panel. */
function sectionPanel(t: Table, s: ReportSection, width: number) {
  return panel(
    t,
    String(s.title ?? '').toUpperCase(),
    s.hint,
    width,
    (s.blocks ?? []).map(b => drawBlock(t, b, width - 4)),
  )
}

/** The sections at one level. A section with no level is a brief one, as report-model.mjs's markdown reads it. */
const sectionsAt = (m: ReportModel, level: 'brief' | 'detail') => (m.sections ?? []).filter(s => s && (s.level ?? 'brief') === level)

/** A finding's tools: the name links to the tool when the surface has a link, else it is plain text. */
function toolLinks(t: Table, tools: ReportTool[]) {
  const { Link, Text } = t
  return tools.map(tool => (tool.url ? <Link href={tool.url} label={tool.name} /> : <Text>{tool.name}</Text>))
}

/** One finding in /analytics's "Fix these": mark, title, savings, the first action, and the tools that help. */
function fixBrief(t: Table, f: ReportFinding) {
  const { Box, Text } = t
  const p = PRIORITY[f.priority] ?? PRIORITY.low
  const tools = f.tools ?? []
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row" gap={1}>
          <Text color={p.colour}>{p.mark}</Text>
          <Text bold>{f.title}</Text>
        </Box>
        {f.savings ? <Text color={INK.gold}>save {f.savings}</Text> : null}
      </Box>
      {f.actions?.[0] ? (
        <Box paddingLeft={2} flexDirection="row">
          <Text color={INK.gold}>→ </Text>
          <Text>{f.actions[0]}</Text>
        </Box>
      ) : null}
      {tools.length ? (
        <Box paddingLeft={2} flexDirection="row" gap={1}>
          <Text dimColor>Tools that help:</Text>
          {toolLinks(t, tools)}
        </Box>
      ) : null}
    </Box>
  )
}

/** One finding in full, as /optimise lays it out. */
function findingFull(t: Table, f: ReportFinding, i: number, width: number) {
  const { Box, Text, Link } = t
  const p = PRIORITY[f.priority] ?? PRIORITY.low
  const tools = f.tools ?? []
  const head = (text: string) => (
    <Box marginTop={1}>
      <Text color={INK.cream} bold>
        ▸ {text}
      </Text>
    </Box>
  )
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={p.colour} paddingX={1} width={width}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={INK.gold} bold>
          {p.mark} {i + 1}. {f.title}
        </Text>
        <Text dimColor>
          {f.priority} priority · {f.confidence} confidence
        </Text>
      </Box>
      {f.savingsDetail ? <Text color={INK.gold}>Could save: {f.savingsDetail}</Text> : null}
      <Box marginTop={1}>
        <Text bold>{f.detected}</Text>
      </Box>
      {f.evidence?.length ? head('Evidence') : null}
      {(f.evidence ?? []).map(e => (
        <Box paddingLeft={2}>
          <Text dimColor>· {e}</Text>
        </Box>
      ))}
      {f.why ? head('Why it costs you') : null}
      {f.why ? (
        <Box paddingLeft={2}>
          <Text>{f.why}</Text>
        </Box>
      ) : null}
      {f.actions?.length ? head('Try') : null}
      {(f.actions ?? []).map((a, k) => (
        <Box paddingLeft={2} flexDirection="row">
          <Text color={INK.gold}>{k + 1}. </Text>
          <Text>{a}</Text>
        </Box>
      ))}
      {f.tradeoffs ? head('Trade-off') : null}
      {f.tradeoffs ? (
        <Box paddingLeft={2}>
          <Text dimColor>{f.tradeoffs}</Text>
        </Box>
      ) : null}
      {tools.length ? head('Tools that help') : null}
      {tools.map(tool => (
        <Box paddingLeft={2} flexDirection="column">
          <Box flexDirection="row" gap={2}>
            <Link href={tool.url} label={tool.name} />
            <Text dimColor>{tool.url}</Text>
          </Box>
          <Text>{tool.what}</Text>
          {tool.claim ? <Text dimColor>{tool.claim}</Text> : null}
          {tool.tradeoff ? <Text dimColor>{tool.tradeoff}</Text> : null}
        </Box>
      ))}
      {f.links?.length ? (
        <Box flexDirection="row" gap={2} marginTop={1}>
          {f.links.map(l => (
            <Link href={l.url} label={`↗ ${l.label}`} />
          ))}
        </Box>
      ) : null}
    </Box>
  )
}

/** /analytics: the brief sections, the top three fixes, and a pointer to /optimise. */
function analyticsBody(t: Table, m: ReportModel, width: number) {
  const { Box, Text } = t
  const fixes = (m.findings ?? []).slice(0, 3)
  return (
    <Box flexDirection="column">
      {sectionsAt(m, 'brief').map(s => sectionPanel(t, s, width))}
      {fixes.length ? panel(t, 'FIX THESE', `top ${fixes.length} of ${m.findings.length} · most useful first`, width, fixes.map(f => fixBrief(t, f))) : null}
      <Text dimColor>Every finding in full, with evidence, fixes and tools: /optimise · ≈ estimated · API-equivalent list prices</Text>
    </Box>
  )
}

/** /optimise: every finding in full, then the detail sections. */
function optimiseBody(t: Table, m: ReportModel, width: number) {
  const { Box, Text } = t
  const findings = m.findings ?? []
  return (
    <Box flexDirection="column">
      {findings.length ? findings.map((f, i) => findingFull(t, f, i, width)) : <Text color={INK.good}>✓ Nothing worth changing. A tidy session.</Text>}
      <Text dimColor>Savings are upper bounds and overlap: don’t add them up.</Text>
      {sectionsAt(m, 'detail').map(s => sectionPanel(t, s, width))}
    </Box>
  )
}

/** The whole report row: a header, then the body for its command. */
function reportView(t: Table, r: FerretReport, columns: number) {
  const { Box, Text } = t
  const m = r.model
  const width = Math.max(60, Math.min(columns - 2, 118))
  const header = (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text color={INK.gold} bold>
          ⦿ TOKEN FERRET
        </Text>
        <Text dimColor>· /{r.kind} · No token left unturned.</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={INK.cream} bold>
          {m.header.title}
        </Text>
      </Box>
      {(m.header.lines ?? []).map(l => (
        <Text dimColor>{l}</Text>
      ))}
      {m.demo ? <Text color={INK.warn}>Demo data: made-up numbers, not your sessions.</Text> : null}
      <Box flexDirection="row" marginTop={1}>
        {(m.tiles ?? []).map(tile => (
          <Box flexDirection="column" width={16}>
            <Text bold color={toneColour(tile.tone)}>
              {tile.value}
            </Text>
            <Text dimColor>{tile.label}</Text>
          </Box>
        ))}
      </Box>
      <Box marginTop={1}>
        <Text>{m.headline}</Text>
      </Box>
    </Box>
  )
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>{header}</Box>
      {r.kind === 'analytics' ? analyticsBody(t, m, width) : optimiseBody(t, m, width)}
    </Box>
  )
}

// ---- Hooks --------------------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    sessionCwd = e.cwd ?? ''
    const commands = [
      { name: 'analytics', description: 'Token Ferret: usage, spend, waste, context and the top fixes for this session', argumentHint: '[last 10 | demo | <session id>]' },
      { name: 'optimise', description: 'Token Ferret: every way to save, with evidence, fixes and tools', argumentHint: '[last 10 | demo | <session id>]' },
      { name: 'dashboard', description: 'Token Ferret: open the analytics and optimisation portal, with the desktop ferret', argumentHint: '[demo]' },
    ]
    for (const c of commands) {
      // One name refused (a built-in, or another plugin's) leaves the others working.
      await $.command.register(c).catch(err => $.ui.log(`ferret-lab: /${c.name} not registered: ${String(err?.message ?? err)}`))
    }
    const result = await next(e)
    $.ui.toast('Token Ferret is here: /analytics · /optimise · /dashboard')
    return result
  })

  on('command.run', { command: 'analytics' }, async ($, e) => runCommand($, 'analytics', String(e.args ?? '')))
  on('command.run', { command: 'optimise' }, async ($, e) => runCommand($, 'optimise', String(e.args ?? '')))

  on('command.run', { command: 'dashboard' }, async ($, e) => {
    const url = await startDashboard($, String(e.args ?? '').includes('demo'))
    if (!url) return { text: 'The dashboard has not started yet. Check that npm run build has been run, then try /dashboard again.', isTextDisplayOnly: true }
    openPopup($, url)
    return { text: `Your dashboard is ready: ${url}  (or click the ferret’s “Click here”)`, isTextDisplayOnly: true }
  })

  // The report, drawn in place of the command's plain row.
  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    const command = e.props.command
    if (command !== 'analytics' && command !== 'optimise') return next(e)
    const key = e.props.text.split('\n')[0] ?? ''
    const record = (await read($, reports)).find(r => r.key === key)
    if (!record) return next(e)
    return reportView($.ui.resolve(e), record, e.viewport?.columns ?? 100)
  })

  on('session.end', async (_$, e, next) => {
    dashboard?.stop()
    return next(e)
  })
}
