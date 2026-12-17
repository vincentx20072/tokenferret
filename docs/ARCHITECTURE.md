# Architecture

This document describes how TokenFerret is structured and why. For the measurement rules see [METHODOLOGY.md](METHODOLOGY.md); for external research see [RESEARCH.md](RESEARCH.md).

## Module map

Source is TypeScript under `src/`, compiled to `dist/` by `tsc`. `scripts/copy-plugin.mjs` copies `dist/` into `plugin/dist/`.

| Path | Role |
|---|---|
| `src/adapters/adapter.ts` | `AgentAdapter` interface: `listSessions`, `resolveSession`, `parse`, `detectEnvironment`. Everything downstream depends only on `SessionModel`. Currently the only implementation is the Claude Code adapter. |
| `src/adapters/claude-code/locate.ts` | Finds main session files and their subagent files under `CLAUDE_CONFIG_DIR` or `~/.claude`. |
| `src/adapters/claude-code/parser.ts` | Streams JSONL into a `SessionModel`: requests (deduplicated by `message.id`), context items, compactions, subagent threads, prompt snapshot. |
| `src/adapters/claude-code/classify.ts` | Maps tool calls and attachments to attribution categories (for example Bash `npm test` to a test-log category). |
| `src/adapters/claude-code/environment.ts` | Reads settings and MCP configuration for names and flags only (for example whether RTK is wired in), for use by the optimiser. |
| `src/core/analyze.ts` | `analyseSession`: attribution, amplification, hotspots, repeated reads, context series, cache statistics. Produces `SessionAnalytics`. |
| `src/core/pricing.ts` | Versioned price registry (USD per million tokens), with effective dates and a long-context tier for Haiku 5.5. |
| `src/core/cost.ts` | Prices a request's usage against the registry. |
| `src/core/tokens.ts` | Characters-to-tokens heuristic for content whose token count is not logged. |
| `src/core/lines.ts` | Chunked JSONL line reader (see decisions below). |
| `src/core/categories.ts` | Category identifiers and their display names and hierarchy. |
| `src/core/redact.ts` | Redaction, control-character stripping and truncation for every displayed or stored label; paths shown relative to the project or `~`. |
| `src/core/paths.ts` | The data directory (`~/.tokenferret` or `$TOKENFERRET_HOME`) and private file modes. |
| `src/core/usage.ts` | Status line snapshots, plan-usage rate, per-session analysis cache. |
| `src/optimise/engine.ts` | Twelve recommendation rules. Each has an id, title, detection criteria (`detect`), evidence, confidence and priority. |
| `src/render/ansi.ts` | Plain ANSI helpers: colour, bars, sparklines, tables. |
| `src/render/format.ts` | Number, currency, percentage and duration formatting. |
| `src/render/reports.ts` | Text and JSON renderers for each command. |
| `src/storage/db.ts` | SQLite connection, WAL mode, versioned migrations, schema. |
| `src/storage/history.ts` | Ingestion (`upsertSession`), incremental detection (`needsIngest`), history queries and trends. |
| `src/cli.ts` | Argument parsing, command dispatch, the `handleHook` function, the status line command, `setup` and `purge`. |
| `src/hook.ts` | Fast entry point for the UserPromptExpansion and UserPromptSubmit hooks. |
| `src/mascot/frames.ts` | Generated from `assets/token-ferret` by `npm run mascot`: Token Ferret's 72 × 56 indexed terminal frames, palette and timings. |
| `src/mascot/sprite.ts` | The four mascot states (idle, searching, success, error), their frames, looping and still poses. |
| `src/mascot/render.ts` | Mascot renderers: terminal half-block pixels (truecolor or 256 colours) and self-contained animated SVG. |
| `src/mascot/player.ts` | Plays the mascot on an interactive stderr while the CLI works, then erases it; decides when it may appear at all. |
| `src/command.ts` | Decides whether a hook input is one of TokenFerret's two commands, shared by the hook and the CLI (Node built-ins only, so the hook stays cheap). |
| `src/index.ts` | Public library API: re-exports the adapter, analysis, rules, pricing, categories, redaction and renderers. Types ship in `dist/index.d.ts`. |
| `src/types.ts`, `src/version.ts` | Shared types; `VERSION` and `PARSER_VERSION` (bump the latter to force history re-ingestion). |

Tests live in `test/` and use synthetic sessions: `test/fixtures.ts` writes transcripts, `test/harness.ts` scripts sessions and runs the built CLI and hook in an isolated home directory. `npm test` builds first.

## Data flow

```
 ~/.claude/projects/<project>/<session>.jsonl        (read-only)
 ~/.claude/projects/<project>/<session>/subagents/*.jsonl
                     |
                     v
          claude-code/locate.ts  --->  SessionRef (files, sizes, mtimes)
                     |
                     v
          claude-code/parser.ts  --->  SessionModel
                                      (requests, context items, compactions,
                                       threads, prompt snapshot, versions)
                     |
                     v
          core/analyze.ts  -------->  SessionAnalytics
          (uses core/pricing, core/cost, core/tokens, classify)
                     |
          +----------+-----------+-------------------+
          |                      |                   |
          v                      v                   v
  render/reports.ts      optimise/engine.ts    storage/history.ts
  (text or JSON)         (Recommendation[])    (SQLite, ~/.tokenferret)
```

`SessionModel` is the agent-independent boundary. A future adapter (see [ROADMAP.md](ROADMAP.md)) only has to produce it.

## Zero-LLM command flow

`/analytics` and `/optimise` must not cost tokens, so they are answered by hooks rather than a prompt. Two hooks share one entry point (`plugin/hooks/hooks.json`):

```
user types /analytics   (or /optimise, /tokenferret:analytics, /tokenferret:optimise)
  -> UserPromptExpansion (Claude Code has resolved the slash command)
     -> node dist/hook.js
        - command_source "plugin" and command_name tokenferret:analytics or tokenferret:optimise:
          import dist/cli.js, handleHook(input) -> {"decision":"block","reason":<report>}
        - anything else (a project's or user's own /analytics, other commands): exit silently
  -> UserPromptSubmit (the raw typed text; a safety net for when no expansion happens, as in claude -p)
     -> node dist/hook.js
        - /tokenferret:analytics or /tokenferret:optimise: answer
        - a bare /analytics or /optimise with nothing after it, when no project or user command or
          skill of that name exists: answer
        - anything else: exit silently; the prompt continues unchanged
     answers carry "hookSpecificOutput":{"hookEventName":"UserPromptSubmit","suppressOriginalPrompt":true}
  -> Claude Code stops the prompt before the model sees it and shows <report>
```

Points to note:

- The report is always for the session the hook came from (`transcript_path`, else `session_id`). A hook never falls back to "the latest session somewhere".
- The UserPromptSubmit hook runs before every prompt. On a non-matching prompt the only cost is Node start-up plus reading stdin and one regular expression, measured at about 22 ms more than a bare Node process. The CLI module is imported only on a match. Both hooks have a 120 s timeout; analysis is linear in session length (a 16,000-request session takes about 2 s).
- Any failure inside the hook is swallowed so that a TokenFerret problem never blocks a prompt. Errors inside `handleHook` are returned as the reason text instead.
- `tokenferret hook` runs the same `handleHook` through the main CLI, for manual testing.
- The plugin command files (`plugin/commands/*.md`) use `!` shell substitution as a fallback. That path does involve the model, which is why it is only a fallback. It is pinned to the invoking session with `--session ${CLAUDE_SESSION_ID}`, and `disable-model-invocation: true` stops the model from running the commands on its own.

## Status line flow

```
Claude Code renders the status line -> runs "tokenferret statusline" with JSON on stdin
  -> (optional) spawn the --wrap command with the same stdin; take its stdout as a prefix
  -> snapshotFromStatusInput(stdin)   keeps rate_limits, context window, cost, session id
  -> saveSnapshot()                   usage-latest.json, usage-history.jsonl (only on change),
                                      sessions/<id>.json
  -> readSessionCache(); if stale (>2 min and transcript size changed) and transcript < 15 MB:
       parse, analyse and recommend, then write sessions/<id>.analysis.json
  -> print: "tokenferret | <ctx>% ctx | <usage>% usage | Reset <t> | <n> optimisations"
     (or "$x equiv" when no plan usage is available)
```

The status line never calls a model and never fails visibly: write errors are caught, and the wrapped command's output is kept.

## Storage

Location: `$TOKENFERRET_HOME` or `~/.tokenferret`. The database is `tokenferret.db`, opened in WAL mode. Migrations are recorded in `schema_migrations`; the current schema is version 1.

| Table | Key | Contents |
|---|---|---|
| `files` | `path` | Ingested transcript path, session id, size, mtime, parser version, ingestion time. Used by `needsIngest` for incremental runs. |
| `sessions` | `session_id` | Agent, project, cwd, git branch, Claude Code version, start and end times, active time, request and tool counts, subagent and compaction counts, primary model, token totals (input, cache read, cache write 5m and 1h, output), cost, no-cache cost, peak context, cache hit ratio, calibration share. |
| `requests` | `request_key` | One row per deduplicated API request: session, thread (main or subagent), timestamp, model, token counts by kind, cost. Indexed on `ts` and `session_id`. |
| `session_categories` | `(session_id, category)` | Introduced tokens, cumulative tokens and cost per attribution category. |
| `session_hotspots` | `(session_id, rank)` | Top 10 hotspots: label (redacted), category, occurrences, original tokens, cumulative tokens, cost. |
| `session_findings` | `(session_id, rule_id)` | Recommendation id, title, priority and confidence. |

Nothing else is stored in the database: no prompt text, file contents or tool output. `purge` deletes the whole `~/.tokenferret` directory. Other files there (usage snapshots, per-session analysis cache, exports from `tokenferret export -o`) are described in [README.md](../README.md#privacy).

## Key decisions

- **No runtime dependencies.** Everything uses Node built-ins. The only dev dependencies are TypeScript, Vitest and the Node type definitions. This keeps the plugin install a plain copy of `dist/`.
- **`node:sqlite` instead of `better-sqlite3`.** The built-in module needs no native compilation, so installs work on any supported Node version without build tools. The cost is that it is still flagged experimental on some Node versions; the CLI silences that specific warning.
- **Plain ANSI renderer instead of Ink.** Reports are one-shot output that must print quickly and be pasteable into a prompt block. A React-based terminal UI would add start-up cost and a dependency tree for no benefit.
- **Chunked line reader instead of `readline`.** Claude Code writes lines of several megabytes (inline tool output and images). `readline` was about three times slower on such files. `core/lines.ts` reads 1 MiB chunks and splits on newlines, and can start at a byte offset for incremental parsing.
- **Deduplication by `message.id` and by `uuid`.** Streaming writes one assistant line per content block, each with identical usage, so usage is counted once per `message.id`. Resumed sessions copy earlier records into new files, so `uuid` deduplication runs across all files of a session.
- **Usage read from the top-level fields only.** The `iterations` array repeats the same totals, so adding it would double-count.
- **Plugin bundles `dist/`.** The plugin must work from its installed location, so `plugin/dist/` is a copy produced by the build. It is regenerated on every `npm run build`.
- **Static, dated price registry.** Prices are a versioned table with effective dates, so old requests keep the prices in force when they were made. This avoids a network call for pricing.
- **Redaction on every label.** Commands and paths are shown and stored only after redaction and truncation. Raw content is measured and fingerprinted, then discarded.
- **Malformed input is counted, not fatal.** Unparseable lines are skipped and counted. A session with no requests yields an error for the interactive commands and is skipped by `history`.

## Performance

Figures measured on the development machine (Windows 11, Node.js with `node:sqlite`). They are indicative, not guarantees.

| Operation | Measurement |
|---|---|
| First `tokenferret history` (full ingest) | 33 s for 540 MB across 67 sessions |
| Subsequent `tokenferret history` (incremental) | about 2 s |
| Analyse one very large session | about 3.4 s for a 91 MB transcript |
| Hook overhead on a non-matching prompt | about 22 ms above a bare Node process |

The status line only re-analyses transcripts below 15 MB and otherwise shows cached values. No breakdown of time between parsing, analysis and rendering has been recorded.

## Known architectural gaps

- Only one adapter exists. The CLI goes through the `AgentAdapter` interface (`claudeCodeAdapter`), but the interface has not yet been exercised by a second agent; adding Codex or OpenCode support (see [ROADMAP.md](ROADMAP.md)) may reshape it.
