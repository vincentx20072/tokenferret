<p align="center">
  <img src="assets/token-ferret/idle.svg" width="428" alt="Token Ferret, a chocolate-brown and cream ferret in brass goggles and a red scarf, carrying a satchel of gold tokens">
</p>

<h1 align="center">TokenFerret</h1>

<p align="center"><em>No token left unturned.</em></p>

**A local-first token profiler for Claude Code.** See where every token in a session went, what it would cost at API prices, and what to change to use fewer.

[![CI](https://github.com/vincentx20072/tokenferret/actions/workflows/ci.yml/badge.svg)](https://github.com/vincentx20072/tokenferret/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)
![Network calls: none](https://img.shields.io/badge/network%20calls-none-brightgreen)

Claude Code shows you how full the context window is right now. It doesn't tell you *why* a long session was expensive. Was it a test log re-sent 40 times, a file read five times, MCP tool definitions riding along on every request, or a cache that kept expiring? TokenFerret rebuilds that story from the transcripts Claude Code already writes to disk, with no proxy, no API key and no network access.

> To *ferret out*: to search tenaciously until you find it. That is the job: TokenFerret follows every token from the moment it enters the context to the last request that paid for it.

```
 TOKENFERRET / ANALYTICS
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

TokenFerret has two slash commands in Claude Code.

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

Both commands are answered **locally by a hook**, so running them makes no model request and adds nothing to your conversation. If you already have your own `/analytics` or `/optimise` command or skill, yours keeps the short name and TokenFerret stays available as `/tokenferret:analytics` and `/tokenferret:optimise`. Text after the short name (`/analytics why is my dashboard empty?`) goes to the model as usual.

## Quick start

Requires [Node.js](https://nodejs.org) 22.13 or later on your `PATH`.

### Claude Code plugin

In Claude Code:

```
/plugin marketplace add vincentx20072/tokenferret
/plugin install tokenferret@tokenferret
```

Then, in any session:

```
/analytics
/optimise
```

The namespaced forms `/tokenferret:analytics` and `/tokenferret:optimise` work too, as does the spelling `/optimize`.

### Command-line tool

```sh
npm install -g tokenferret      # once published to npm
```

Or from source:

```sh
git clone https://github.com/vincentx20072/tokenferret.git
cd tokenferret
npm ci          # also builds
npm link
```

Then run it in a project directory you've used Claude Code in:

```sh
tokenferret               # analytics for the latest session in this directory
tokenferret optimise      # recommendations
```

## Command-line reference

```
tokenferret [command] [options]
```

| Command | What it does |
|---|---|
| `analytics` | Full session report (default) |
| `optimise` | Evidence-based recommendations (aliases: `optimize`, `opt`) |
| `purge --yes` | Delete all TokenFerret data (`~/.tokenferret`) |
| `mascot [state]` | Meet Token Ferret: `idle`, `searching`, `success` or `error` |

| Option | Meaning |
|---|---|
| `-s, --session <id>` | Session id; a prefix is enough. Default: the latest session for this directory |
| `--transcript <path>` | Analyse a specific transcript file |
| `--cwd <dir>` | Directory whose sessions to analyse |
| `--json` | Machine-readable output |
| `--plain`, `--no-color` | Disable colours (and the mascot) |
| `--no-mascot` | Keep Token Ferret out of the terminal |

The same analysis is available as a library: `import { analyseSession, recommend } from 'tokenferret'` (types included).

## Subscription usage (optional status line)

Claude Code exposes plan limits (5-hour and weekly usage) only to status line commands. To show them in `/analytics`, add TokenFerret's status line to `~/.claude/settings.json`:

```json
"statusLine": { "type": "command", "command": "tokenferret statusline" }
```

If you already have a status line, keep it and append TokenFerret's segment:

```json
"statusLine": { "type": "command", "command": "tokenferret statusline --wrap \"<your existing command>\"" }
```

The status line never calls a model. It saves the latest usage snapshot and prints a short segment: context %, plan usage %, API-equivalent cost and the number of optimisation opportunities.

## Meet Token Ferret

Token Ferret is TokenFerret's mascot: a meticulous little ferret in brass explorer goggles and a red scarf, with a satchel of gold tokens. On an interactive terminal it keeps you company while TokenFerret works, then gets out of the way before the report prints.

| Idle | Searching | Success | Error |
|:-:|:-:|:-:|:-:|
| <img src="assets/token-ferret/idle.svg" width="214" alt="Idle: standing with nose raised, breathing and blinking, tail curled"> | <img src="assets/token-ferret/searching.svg" width="214" alt="Searching: nose to the ground, sniffing and walking"> | <img src="assets/token-ferret/success.svg" width="214" alt="Success: spots a token, picks it up, stows it in the satchel and celebrates"> | <img src="assets/token-ferret/error.svg" width="214" alt="Error: a confused head tilt under a floating question mark"> |

- **Searching** while transcripts are found, read and analysed.
- **Success** once when the report or history is ready: Token Ferret finds a token and stows it in the satchel. It plays once, then returns to idle.
- **Error**: a confused head tilt above the error message.
- `tokenferret mascot [state]` shows the poses. Press Ctrl+C to stop. The command uses a text preview when colour graphics are unavailable.

During analysis, the mascot appears on stderr in an interactive colour terminal when work takes longer than about a third of a second. It stays hidden in Claude Code, in piped reports, with `--json` or `--plain`, under `NO_COLOR` and in CI. Turn it off with `--no-mascot` or `TOKENFERRET_MASCOT=off`. Set `TOKENFERRET_REDUCED_MOTION=1` for still poses. The SVGs above honour your system's reduced-motion setting. (They loop success so you can see it.)

The artwork lives in [`assets/token-ferret`](assets/token-ferret): one transparent sprite strip per state, with frame sizes, counts and timings in `animations.json`. The same folder has a dependency-free `<token-ferret>` web component (`token-ferret.js`) with pixel-sharp scaling and reduced-motion support. Run `npm run mascot:preview` to see all four states in a browser. Library users can draw the terminal version with `renderMascotAnsi` and `renderMascotSvg`.

## How it works

1. **Find the transcript.** Claude Code writes every session to `~/.claude/projects/<project>/<session>.jsonl`, and subagents to a `subagents/` folder beside it. In the plugin, the hook is given the exact path.
2. **Count each request once.** Claude Code writes one line per content block, all carrying the same usage, so a naive sum over-counts by around 2.7×. TokenFerret deduplicates by message id across all of a session's files. Cross-checked against an independent aggregator on 8,003 requests, the totals agreed to within 0.02%.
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

- **Read-only.** TokenFerret never modifies Claude Code's transcripts or settings. `setup` only prints instructions.
- **Local-only.** No network calls, no telemetry, no account, no API key.
- **No content stored.** TokenFerret stores numbers and short redacted labels (such as `npm test` or a file name), never prompts, file contents or tool output. Likely secrets (API keys, tokens, credentials in URLs) are redacted from labels.
- **One place on disk.** Everything lives under `~/.tokenferret` (or `$TOKENFERRET_HOME`). `tokenferret purge --yes` deletes it all.

See [SECURITY.md](SECURITY.md) for the threat model and how to report a vulnerability.

## Limitations

- **Attribution is an estimate.** Token totals are measured; the split between categories is calibrated from content sizes, not exact tokenisation.
- **API-equivalent cost isn't a bill.** On Pro and Max plans it shows what the same usage would cost at API list prices, not what you pay.
- **Unlogged requests are excluded.** Requests Claude Code doesn't write to the transcript (for example compaction summaries) aren't counted.
- **The transcript format is undocumented.** TokenFerret relies on some undocumented record types. When they're missing it reports less detail rather than failing.
- **Prices change.** The pricing table is dated 2026-12-17; check [`src/core/pricing.ts`](src/core/pricing.ts) before relying on cost figures.
- **Rebuild causes are correlations.** TokenFerret reports when the cache was rewritten and the most likely reason; it can't prove the cause.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/analytics` sends a prompt to the model instead of printing a report | The hook isn't running. Check `/hooks` for the TokenFerret entries and that `node --version` is 22.13 or later in the environment Claude Code starts from (the hooks run `node` from your `PATH`). The fallback still shows the report for the current session, at the cost of one model request. |
| `/analytics` runs a different command | You have your own `/analytics` command or skill, which keeps the short name. Use `/tokenferret:analytics`. |
| The cost reads "n/a" or starts with "≥" | The session used a model missing from TokenFerret's pricing table, so its cost can't be calculated. Update TokenFerret. |
| A forked or resumed session shows "Copied from session …" | Responses copied from the earlier session were billed there, so they are left out of this session's totals. |
| "No Claude Code sessions found" | TokenFerret reads `~/.claude/projects`, or `$CLAUDE_CONFIG_DIR/projects` if you set that variable. |
| "No model requests recorded in this session yet" | Send a prompt first. |
| Subscription usage says "Unavailable" | Install the [status line](#subscription-usage-optional-status-line). |
| The first `tokenferret history` is slow | It ingests every transcript once (about 30 s for 540 MB in testing). Later runs are incremental and take a couple of seconds. |

## Uninstall

```
/plugin uninstall tokenferret@tokenferret
/plugin marketplace remove tokenferret
```

```sh
tokenferret purge --yes        # delete tokenferret's local data
npm uninstall -g tokenferret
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
