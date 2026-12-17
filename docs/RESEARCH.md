# Research notes

Background research behind TokenFerret, consolidated from internal research notes. Dated 2026-12-17. Vendor benchmark figures and star counts were not independently verified. Licence statements come from each repository's licence file or the GitHub API at the time of research.

Methodology for how TokenFerret classifies and estimates numbers is in [METHODOLOGY.md](METHODOLOGY.md).

## 1. What can be measured, estimated or not accessed

| Class | Item | Source or basis |
|---|---|---|
| Measured | Per-request usage: input, output, cache read, cache write (5 minute and 1 hour), thinking tokens | `message.usage` on assistant records, deduplicated by `message.id` |
| Measured | Context size per request | Sum of input and cache tokens on each request |
| Measured | Compaction pre- and post-token counts | `compactMetadata` on `system` records with `subtype: "compact_boundary"` |
| Measured | Plan rate-limit percentages and reset times | `rate_limits` in the status line JSON (subscribers, after the first response) |
| Estimated | Per-category attribution of input tokens | Content sizes in the transcript, calibrated against request totals |
| Estimated | Amplification (how long a result stays in context and how often it is re-sent) | Attribution plus request timeline |
| Estimated | Split of the hidden prefix (system prompt, tool definitions) | `prompt_snapshot` attachment sizes, character-based estimate |
| Estimated | Cost attribution to categories | Estimated tokens multiplied by list rates |
| Not accessible | Exact model input tokens | Tokenisation is not exposed offline |
| Not accessible | Requests that Claude Code does not log | e.g. compaction summarisation, internal WebFetch summarisation, title generation |
| Not accessible | Plan allowance in tokens | Anthropic does not publish it; only percentages are available |

## 2. Claude Code transcript format

- Location: `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl`; subagents in `<session-id>/subagents/agent-<id>.jsonl` with a `.meta.json` sibling. `CLAUDE_CONFIG_DIR` overrides the root.
- One API request produces several assistant lines (one per content block) that repeat identical `usage`. Counting every line overcounts by about 2.7x on the sample corpus, so usage is counted once per `message.id`. Some ids also appear in more than one file (resumed sessions), so deduplication is global.
- Compaction appears as a `system` record with `subtype: "compact_boundary"`, followed by a `user` record with `isCompactSummary: true`.
- Several record types are undocumented (`prompt_snapshot`, `instructions`, `queued_command` attachments). The parser degrades gracefully when they are absent.
- Malformed lines occur (about 0.05% of lines in the sample). They are skipped and counted.
- Survey corpus: 150 files, about 539 MB, Claude Code 2.1.318 to 2.1.351 ([transcript-format.md](transcript-format.md)).

Sources: [transcript-format.md](transcript-format.md) and the Claude Code documentation.

## 3. Claude Code surfaces relevant to TokenFerret

- **Plugins**: `.claude-plugin/plugin.json`, `commands/`, `hooks/hooks.json`. Commands are namespaced, so `/tokenferret:analytics` is the full form.
- **UserPromptExpansion hook**: fires after Claude Code resolves a slash command, with `command_name` (plugin commands are namespaced, e.g. `tokenferret:analytics`) and `command_source` (`plugin`, `projectSettings`, …). Returning `{"decision":"block","reason":...}` stops the expansion with no model request. TokenFerret uses it so that only its own plugin commands are answered, never a project's or user's command of the same name. Checked live with a probe plugin in a headless run.
- **UserPromptSubmit hook**: receives the raw prompt. Returning `{"decision":"block","reason":...}` rejects the prompt before the model processes it, and the reason is shown to the user. TokenFerret uses this to answer `/analytics` and `/optimise` without a model request. Documented behaviour, checked with a headless Claude Code run.
- **Status line**: receives JSON on stdin with `cost`, `context_window`, `prompt_cache` and `rate_limits` fields. `rate_limits` is the only official source of plan usage found.
- **`/usage`, `/context`, `/cost`**: built-in, per live session. `/context` gives a category breakdown of the current context but keeps no history.
- **OpenTelemetry**: `claude_code.api_request` and `claude_code.compaction` events are an official alternative source. Not used by TokenFerret yet.
- **MCP tool search** (on by default) and **Code Mode** (experimental, off by default) reduce tool-definition overhead.

Sources: https://code.claude.com/docs/en/hooks, https://code.claude.com/docs/en/statusline, https://code.claude.com/docs/en/monitoring-usage, https://code.claude.com/docs/en/context-window, https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/code-mode.

## 4. Existing tools

| Tool | Licence | What it does | Gap relative to TokenFerret |
|---|---|---|---|
| ccusage (ryoppippi/ccusage) | MIT | Token and cost tables by session, day and 5-hour block; JSON output; LiteLLM pricing | No context or category attribution, no amplification, no recommendations |
| Claude-Code-Usage-Monitor (Maciek-roboblog) | MIT | Live plan-limit tracking with estimated limits | Plan limits are hardcoded estimates; no history or attribution |
| ccwhy / claude-usage-analyzer | MIT (per README) | Identifies token sinks and suggests fixes | Closest overlap on recommendations; no per-category history |
| aarora79/claude-code-usage-analyzer | MIT | Cost and token breakdown by model and token type | No attribution |
| ColeMurray/claude-code-otel | MIT | Grafana and Prometheus stack over OpenTelemetry | Requires running a monitoring stack |
| yurukusa/cc-context-check | No licence stated | Context fill percentage per session | Fill only |
| Built-in `/context`, `/usage` | Part of Claude Code | Live session breakdown and plan usage | Live only, no history |
| Repeated-read hooks (read-once, claude-context-optimizer, AIEA) | Various | Block or warn on repeated reads | Enforcement or warnings, not historical reports |

The differentiators TokenFerret targets (historical, local, per-category attribution with amplification and read-waste evidence) were not found together in any single tool at the time of research. Parts of each exist separately, so the positioning should stay modest.

Sources: https://github.com/ryoppippi/ccusage, https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor, https://github.com/SingggggYee/claude-usage-analyzer, https://github.com/aarora79/claude-code-usage-analyzer, https://github.com/ColeMurray/claude-code-otel, https://github.com/yurukusa/cc-context-check.

### Optimisation tools (recommendations, not analytics)

- **RTK** (rtk-ai/rtk): Apache-2.0. A PreToolUse hook rewrites Bash commands to filtered variants. The separate `rtk-proxy` daemon is BUSL-1.1. https://github.com/rtk-ai/rtk
- **Context Mode** (mksglu/context-mode): Elastic License 2.0, which is source-available rather than open source and restricts hosted use. Sends large outputs to a local SQLite index. https://github.com/mksglu/context-mode
- **Serena** (oraios/serena): GPL-3.0-or-later for the application. Symbol-level code navigation over MCP. https://github.com/oraios/serena
- **cleanroom** (ClariSortAi/cleanroom): MIT. Switches off unused plugins, MCP servers and skills. https://github.com/ClariSortAi/cleanroom
- **Pi** (earendil-works/pi): a separate coding agent, not a Claude Code add-on. Relevant only for a future adapter.

TokenFerret reuses no third-party code. The licences above were reviewed so that any recommendation of these tools is accurate. TokenFerret only detects them and names them in advice; it does not install, configure or bundle them.

## 5. Pricing

- Source: https://platform.claude.com/docs/en/about-claude/pricing.
- Cache writes are priced separately for 5-minute (1.25x input for most models) and 1-hour (2x input) TTLs, so the 5-minute and 1-hour write counts are kept apart.
- Haiku 5.5 has a length tier at 100k prompt tokens, not 200k. Most other current models have no tier in the table.
- Batch and data-residency multipliers are not applied.
- ccusage's default 1-hour write multiplier matches Anthropic's published 2x. Monitor applies a fixed 1.25x, which is stale for 1-hour writes and for newer models.
- The TokenFerret price registry is static and dated 2026-12-17 in `src/core/pricing.ts`. Historical requests are priced with the entry in force on the request date.

## 6. Name availability

- npm `tokenferret` is taken (v1.3.1, an unrelated LLM model registry). `@bouncei/tokenferret` (v0.0.1, a Claude Code context tool) is also published.
- Before publishing, choose a scoped name. The CLI binary can stay `tokenferret` for local installs.

## 7. Open questions

- Whether ccusage encodes the Haiku 5.5 100k tier. Not verified.
- Exact pricing for retired 3.x models is not on the current pricing page. TokenFerret should mark logs from those models as unpriced rather than guess.
- Whether every Claude Code version writes the 5-minute and 1-hour cache-write breakdown. Needs checking on more machines.
- Whether a `UserPromptSubmit` block ever triggers a model call. Verified headless as stated in the README; re-verify after Claude Code upgrades.
