/**
 * Public library API. The CLI (src/cli.ts) is built on these exports.
 *
 *   const ref = claudeCodeAdapter.resolveSession({ cwd: process.cwd() });
 *   const a = analyseSession(await claudeCodeAdapter.parse(ref!));
 *   console.log(renderAnalytics(a, recommend({ a })));
 */
export type * from './types.js';
export { claudeCodeAdapter, ADAPTERS, type AgentAdapter } from './adapters/adapter.js';
export type { SessionRef } from './adapters/claude-code/locate.js';
export {
  analyseSession,
  type SessionAnalytics,
  type Hotspot,
  type ItemImpact,
  type CategoryStats,
  type RepeatedRead,
  type ThreadSummary,
  type ModelSummary,
} from './core/analyze.js';
export { recommend, RULES, type Recommendation, type Rule } from './optimise/engine.js';
export { requestCost, usageCost, type CostBreakdown } from './core/cost.js';
export { PRICING, PRICING_VERSION, findPrice, normaliseModelId } from './core/pricing.js';
export { CATEGORIES, categoryName } from './core/categories.js';
export { estimateTokens } from './core/tokens.js';
export { redact, safeLabel } from './core/redact.js';
export { renderAnalytics, renderOptimise, renderHistory, toExport, type HistoryData } from './render/reports.js';
export { setColor } from './render/ansi.js';
export {
  mascotFrames,
  mascotAnimation,
  MASCOT_STATES,
  MASCOT_GROUND,
  MASCOT_WIDTH,
  MASCOT_HEIGHT,
  PALETTE as MASCOT_PALETTE,
  type MascotState,
  type MascotFrame,
  type MascotAnimation,
} from './mascot/sprite.js';
export { renderMascotAnsi, renderMascotSvg, type AnsiOptions, type SvgOptions, type ColorDepth } from './mascot/render.js';
export { VERSION } from './version.js';
