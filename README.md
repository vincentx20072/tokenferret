# tokentr

**A local-first token profiler for Claude Code.** See where every token in a session went, what it would cost at API prices, and what to change to use fewer.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)
![Network calls: none](https://img.shields.io/badge/network%20calls-none-brightgreen)

Claude Code shows you how full the context window is right now. It doesn't tell you *why* a long session was expensive. Was it a test log re-sent 40 times, a file read five times, MCP tool definitions riding along on every request, or a cache that kept expiring? tokentr rebuilds that story from the transcripts Claude Code already writes to disk, with no proxy, no API key and no network access.

> The name comes from **tr**, the trace of a matrix: the sum along the diagonal. tokentr sums what every request actually processed.

```
 TOKENTR / ANALYTICS
 ────────────────────────────────────────────────────────
 INPUT TOKEN BREAKDOWN  ≈ share of processed input

 Category                          Share                   Now     Cost
 Tool results                        32%  ████░░░░░░░░░░  1.4k   $0.229
   Source files & file reads         30%                  1.4k   $0.209
 Terminal output                     28%  ████░░░░░░░░░░  5.6k   $0.245
   Test logs                         19%                  5.6k   $0.173
   Git diffs                          8%                     0   $0.067
 System prompt & tool definitions    28%  ████░░░░░░░░░░  9.9k   $0.176

 TOP TOKEN HOTSPOTS  ≈

 1. src/sync/engine.ts         435k  23×  $0.180
 2. npm test                   297k  12×  $0.173
 3. System prompt              262k  40×  $0.115
```

<sub>Excerpt from a synthetic demo session. Full reports: [examples/analytics.txt](examples/analytics.txt), [examples/optimise.txt](examples/optimise.txt).</sub>

## Features

tokentr has two slash commands in Claude Code.

**`/analytics`** shows the whole session in one report:

- **Overview**: project, duration, models, requests, prompts, tool calls, subagents and compactions.
- **Tokens and cost**: measured input, cache reads, cache writes (5-minute and 1-hour) and output, priced at API list rates, per model, with the share spent in subagents.
- **Context window**: current usage, peak, growth per request, compactions, and a sparkline of growth over the session.
- **Attribution**: processed input split into categories (system prompt, tool definitions, file reads, test logs, git diffs, MCP results, instructions, thinking and more), each with its share, what's still in context now, and its cost.
- **Hotspots**: the operations that cost the most, and how many times each was re-processed ("amplification"), plus files re-read without changes.
- **Cache**: hit ratio, money saved by caching, and cache rebuilds with their likely cause.
- **Subscription usage**: 5-hour and weekly plan usage, burn rate and time to limit, when the optional status line is installed.
- **Optimisation summary**: the opportunities `/optimise` will explain.

**`/optimise`** turns that evidence into recommendations. Each one states what was detected, the evidence, why it matters, concrete actions, the likely saving, the trade-offs, and a confidence level. Twelve deterministic rules cover terminal output, test and build logs, git diffs, research output, repeated and large file reads, tool definitions, instruction files, cache behaviour, context growth, subagents and model choice.

Both commands are answered **locally by a hook**, so running them makes no model request and adds nothing to your conversation.

## Quick start

Requires [Node.js](https://nodejs.org) 22.13 or later on your `PATH`.

### Claude Code plugin

In Claude Code:

```
/plugin marketplace add vincentx20072/tokentr
/plugin install tokentr@tokentr
```

Then, in any session:

```
/analytics
/optimise
```

The namespaced forms `/tokentr:analytics` and `/tokentr:optimise` work too, as does the spelling `/optimize`.

### Command-line tool

```sh
npm install -g tokentr      # once published to npm
```

Or from source:

```sh
git clone https://github.com/vincentx20072/tokentr.git
cd tokentr
npm ci          # also builds
npm link
```

Then run it in a project directory you've used Claude Code in:

```sh
tokentr               # analytics for the latest session in this directory
tokentr optimise      # recommendations
tokentr history       # trends across all your sessions
```

## Command-line reference

```
tokentr [command] [options]
```

| Command | What it does |
|---|---|
| `analytics` | Full session report (default) |
| `optimise` | Evidence-based recommendations (aliases: `optimize`, `opt`) |
| `history` | Daily, weekly or monthly usage across sessions, by project and model, with recurring findings. Stored locally in SQLite |
| `export` | Export the analysis as JSON or CSV |
| `sessions` | List recent sessions |
| `setup` | Print installation instructions. Changes nothing |
| `statusline` | Status line command for Claude Code (reads JSON on stdin) |
| `purge --yes` | Delete all tokentr data (`~/.tokentr`) |
| `hook` | `UserPromptSubmit` hook entry point used by the plugin (reads JSON on stdin) |

| Option | Meaning |
|---|---|
| `-s, --session <id>` | Session id; a prefix is enough. Default: the latest session for this directory |
| `--transcript <path>` | Analyse a specific transcript file |
| `--cwd <dir>` | Directory whose sessions to analyse |
| `--json` | Machine-readable output |
| `--period day\|week\|month` | `history` grouping (default `day`) |
| `--project <name>` | Filter `history` by project |
| `--limit <n>` | Rows to show |
| `--format json\|csv`, `--items`, `-o <file>` | `export` format, per-item detail (labels only), output file |
| `--plain`, `--no-color` | Disable colours |
| `--wrap <command>` | `statusline`: run your existing status line and append tokentr's segment |

The same analysis is available as a library: `import { analyseSession, recommend } from 'tokentr'` (types included).

## Subscription usage (optional status line)

Claude Code exposes plan limits (5-hour and weekly usage) only to status line commands. To show them in `/analytics`, add tokentr's status line to `~/.claude/settings.json`:

```json
"statusLine": { "type": "command", "command": "tokentr statusline" }
```

If you already have a status line, keep it and append tokentr's segment:

```json
"statusLine": { "type": "command", "command": "tokentr statusline --wrap \"<your existing command>\"" }
```

The status line never calls a model. It saves the latest usage snapshot and prints a short segment: context %, plan usage %, API-equivalent cost and the number of optimisation opportunities.

## How it works

1. **Find the transcript.** Claude Code writes every session to `~/.claude/projects/<project>/<session>.jsonl`, and subagents to a `subagents/` folder beside it. In the plugin, the hook is given the exact path.
2. **Count each request once.** Claude Code writes one line per content block, all carrying the same usage, so a naive sum over-counts by around 2.7×. tokentr deduplicates by message id across all of a session's files. Cross-checked against an independent aggregator on 8,003 requests, the totals agreed to within 0.02%.
3. **Price it.** Tokens are priced from a versioned table of list prices ([`src/core/pricing.ts`](src/core/pricing.ts)), including cache-write durations, long-context tiers, fast mode and data-residency multipliers.
4. **Attribute it.** Every piece of content that enters the context (tool results, file reads, instructions, injected reminders, thinking) is sized and followed until compaction removes it. Estimates are calibrated against the measured growth of each request's prompt, so the category totals add up exactly to the measured input tokens and input cost.
5. **Recommend.** Deterministic rules with explicit thresholds turn the attribution into recommendations. Nothing is sent to a model.

The full method, its assumptions and how confidence is decided are in [docs/METHODOLOGY.md](docs/METHODOLOGY.md). The code is mapped out in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Measured and estimated

| Figure | Kind | Source |
|---|---|---|
| Requests; input, cache read, cache write, output and thinking tokens | **Measured** | `usage` on each API response, counted once per message id |
| Context size, peak, compaction before and after | **Measured** | Request usage and compaction metadata |
| Plan usage % and reset times | **Measured** (with status line) | Claude Code's `rate_limits` |
| API-equivalent cost | Calculated | Measured tokens × list prices |
| Category attribution, hotspots, amplification | **Estimated** (marked ≈) | Content sizes calibrated against measured totals |

## Privacy

- **Read-only.** tokentr never modifies Claude Code's transcripts or settings. `setup` only prints instructions.
- **Local-only.** No network calls, no telemetry, no account, no API key.
- **No content stored.** tokentr stores numbers and short redacted labels (such as `npm test` or a file name), never prompts, file contents or tool output. Likely secrets (API keys, tokens, credentials in URLs) are redacted from labels.
- **One place on disk.** Everything lives under `~/.tokentr` (or `$TOKENTR_HOME`). `tokentr purge --yes` deletes it all.

See [SECURITY.md](SECURITY.md) for the threat model and how to report a vulnerability.

## Limitations

- **Attribution is an estimate.** Token totals are measured; the split between categories is calibrated from content sizes, not exact tokenisation.
- **API-equivalent cost isn't a bill.** On Pro and Max plans it shows what the same usage would cost at API list prices, not what you pay.
- **Unlogged requests are excluded.** Requests Claude Code doesn't write to the transcript (for example compaction summaries) aren't counted.
- **The transcript format is undocumented.** tokentr relies on some undocumented record types. When they're missing it reports less detail rather than failing.
- **Prices change.** The pricing table is dated 2026-12-17; check [`src/core/pricing.ts`](src/core/pricing.ts) before relying on cost figures.
- **Rebuild causes are correlations.** tokentr reports when the cache was rewritten and the most likely reason; it can't prove the cause.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/analytics` sends a prompt to the model instead of printing a report | The hook isn't running. Check `/hooks` for the tokentr entry and that `node --version` is 22.13 or later. The fallback still shows the report, at the cost of one model request. |
| "No Claude Code sessions found" | tokentr reads `~/.claude/projects`, or `$CLAUDE_CONFIG_DIR/projects` if you set that variable. |
| "No model requests recorded in this session yet" | Send a prompt first. |
| Subscription usage says "Unavailable" | Install the [status line](#subscription-usage-optional-status-line). |
| The first `tokentr history` is slow | It ingests every transcript once (about 30 s for 540 MB in testing). Later runs are incremental and take a couple of seconds. |

## Uninstall

```
/plugin uninstall tokentr@tokentr
/plugin marketplace remove tokentr
```

```sh
tokentr purge --yes        # delete tokentr's local data
npm uninstall -g tokentr
```

Remove the `statusLine` entry from `~/.claude/settings.json` if you added one.

## Documentation

- [docs/METHODOLOGY.md](docs/METHODOLOGY.md): accounting, cost, attribution, confidence and sources of error
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data flow, the hook, storage and design decisions
- [docs/transcript-format.md](docs/transcript-format.md): a survey of Claude Code's transcript format
- [docs/RESEARCH.md](docs/RESEARCH.md): background research, related tools and pricing
- [docs/ROADMAP.md](docs/ROADMAP.md): staged roadmap (V0.1 to V1.0) and principles
- [CHANGELOG.md](CHANGELOG.md)

## Contributing

Bug reports, rules and pricing fixes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Please never paste transcripts, prompts or code into an issue.

## License

[MIT](LICENSE)
