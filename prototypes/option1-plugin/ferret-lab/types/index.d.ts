// What the ferret-lab mod keeps in $.state for the session, and the report model it draws.
// The ferret itself lives on the desktop (option4-companion's popup); nothing here draws it.

export type Tone = 'gold' | 'good' | 'warn' | 'bad' | 'dim' | 'plain'

/** One row of a tree block: the main agent (depth 0) or a subagent under it (depth 1). */
export type TreeRow = {
  depth: 0 | 1
  label: string
  value: string
  note?: string
  /** What the subagent was asked to do, drawn in quotes on the next line. */
  task?: string
  /** The last subagent under its parent: draws └─ instead of ├─. */
  last?: boolean
  tone?: Tone
}

export type ReportBlock =
  | { kind: 'kv'; rows: { label: string; value: string; note?: string; tone?: Tone }[] }
  | { kind: 'bars'; rows: { label: string; ratio: number; value: string; note?: string; tone?: Tone }[] }
  | { kind: 'table'; columns: { label: string; align?: 'right' }[]; rows: string[][]; tones?: (Tone | undefined)[] }
  | {
      kind: 'spark'
      label: string
      values: number[]
      note?: string
      axis?: 'hours'
      /** Scale the chart to this value instead of the data's maximum. */
      max?: number
      /** 0..1 of the scale: cells at or above it are drawn in the warn tone. */
      threshold?: number
      /** Indices of values to mark with ▲ on a second line. */
      marks?: number[]
    }
  | { kind: 'tree'; rows: TreeRow[] }
  | { kind: 'text'; text: string; tone?: Tone }
  | { kind: 'subhead'; text: string }

/** A tool that may help with a finding, from shared/tool-catalogue.mjs. */
export type ReportTool = {
  id?: string
  name: string
  url: string
  what: string
  /** The project's own savings claim, shown dimmed. */
  claim?: string
  tradeoff?: string
}

export type ReportFinding = {
  id: string
  priority: 'high' | 'medium' | 'low'
  confidence: string
  title: string
  detected: string
  savings: string | null
  savingsDetail: string | null
  evidence: string[]
  why: string
  actions: string[]
  tradeoffs: string
  links: { label: string; url: string }[]
  tools: ReportTool[]
}

export type ReportSection = {
  id: string
  title: string
  hint?: string
  /** 'brief' sections are in /analytics; 'detail' sections only in /optimise. */
  level: 'brief' | 'detail'
  blocks: ReportBlock[]
}

/** prototypes/shared/report-model.mjs's buildModel(), as report.mjs --json sends it. */
export type ReportModel = {
  scope: 'session' | 'pooled'
  demo: boolean
  header: { title: string; lines: string[] }
  tiles: { label: string; value: string; tone: Tone }[]
  headline: string
  sections: ReportSection[]
  findings: ReportFinding[]
}

/** One /analytics or /optimise run, found again by the first line of its transcript row. */
export type FerretReport = {
  key: string
  kind: 'analytics' | 'optimise'
  model: ReportModel
}

declare module 'claude-code' {
  interface PluginState {
    'ferret-lab': {
      reports: Shaped<FerretReport[]>
    }
  }
}
