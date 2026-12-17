# TokenFerret methodology

This document explains how TokenFerret measures, estimates and attributes token consumption, and
where its numbers can be wrong. Every reported metric is classified as **measured**, **estimated**
or **unavailable**. Estimates are never presented as observations, and unexplained consumption is
reported as *unattributed* rather than spread across known categories.

## 1. Data sources

| Source | Used for | Quality |
| --- | --- | --- |
| Claude Code session transcripts (`~/.claude/projects/<encoded-cwd>/<session>.jsonl`, subagents in `<session>/subagents/agent-<id>.jsonl`) | Per-request usage, models, timing, tool calls and results, compaction boundaries, injected context | Usage is authoritative (copied from API responses); content sizes are observed |
| `attachment` records of type `prompt_snapshot` (Claude Code ≥ 2.1.3xx, undocumented) | Size of the system prompt and of built-in / MCP tool definitions | Observed characters, estimated tokens |
| Status line stdin JSON (`rate_limits`, `context_window`) | Subscription usage (5-hour and 7-day percentages, reset times), context window size | Measured, reported by Claude Code |
| Local configuration (`settings.json`, `.mcp.json`, `~/.claude.json` `mcpServers` keys only) | Detecting installed optimisation tools and MCP servers | Names and flags only |

TokenFerret never calls a model, never reads credentials and never contacts a network service.

## 2. Token accounting (measured)

* **One API request = one unique `message.id`.** Claude Code writes one transcript line per content
  block of a streamed response and repeats the identical `usage` object on each line. Usage is counted
  once per id; summing lines naively over-counts by ~2.7× on real logs.
* Lines are also de-duplicated by `uuid`, and a response already seen in another file of the same
  session is not counted again.
* **Forked and resumed sessions** copy the earlier session's history into a new transcript. Those
  responses were billed in the earlier session, so they are left out of every total and reported
  separately ("copied from session …"). Recent Claude Code versions mark copied records with
  `forkedFrom`. For older transcripts without the mark, a transcript whose first records are older
  than the file itself is matched against the sibling transcript it shares records with; responses
  found in both belong to that earlier session. The copied history still counts towards the context
  the new session carries.
* Token counts that are negative, fractional or above 10⁹ are treated as corrupt, counted as 0 and
  flagged in the report notes.
* `<synthetic>` assistant messages (local error messages) and API-error records are excluded.
* Categories, which are mutually exclusive:
  * **Uncached input** = `input_tokens`
  * **Cache reads** = `cache_read_input_tokens`
  * **Cache writes** = `cache_creation_input_tokens`, split into 5-minute and 1-hour TTL using
    `cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`. Older logs without the
    split are treated as 5-minute writes.
  * **Output** = `output_tokens` (includes thinking; `output_tokens_details.thinking_tokens` is
    recorded separately when present).
  * **Prompt size of a request** = uncached + cache reads + cache writes. **Total processed** = prompt
    size + output.
  * `usage.iterations` duplicates the top-level totals and is not added again.
* Subagent requests are accounted separately per thread and included in session totals.
* Validation: on 8,003 requests across 150 local transcript files, stored totals matched an independent
  aggregator using ccusage's de-duplication rule to within 0.02% for every token type (the remaining
  difference was the live session growing between the two runs).

## 3. Cost accounting

API-equivalent cost is computed per request from measured tokens and a versioned pricing registry
(`src/core/pricing.ts`, verified against <https://platform.claude.com/docs/en/about-claude/pricing> on
2026-12-17):

```
cost = input × input_rate
     + cache_read × cache_read_rate
     + cache_write_5m × 1.25 × input_rate
     + cache_write_1h × 2 × input_rate
     + output × output_rate
     + web_search_requests × $0.01
```

* **Cache-read multiplier is model-specific:** 0.1× for most models, 0.05× for Opus 5.5 and Sonnet 5.5,
  and 0.025× for Fable/Mythos 5.1 and 5.2.
* **Prompt-length tiers are per request:** a Haiku 5.5 request whose prompt (including cache reads and
  writes) exceeds 100,000 tokens is priced entirely at the higher tier. The historical >200k premium
  for Sonnet 4 and 4.5 is retained for old logs.
* **Fast mode** (`usage.speed = "fast"`) uses fast-mode base rates, with cache multipliers applied on
  top.
* **Data residency:** `usage.inference_geo = "us"` applies a 1.1× multiplier.
* **Model matching** normalises date suffixes and `[1m]` markers, and picks the longest matching id,
  so `claude-opus-4-5` is never priced as `claude-opus-4`. Each registry entry carries an effective
  date; a request is priced with the entry in force at its timestamp.
* **Unknown models** are reported as unpriced and excluded from cost totals, never guessed. The
  headline then reads "n/a" (no priced requests) or "≥ $X" (a lower bound), never a misleading $0.
* **No-cache counterfactual:** every prompt token billed at the base input rate.
  **Cache savings** = no-cache input cost − actual input cost.

**API-equivalent cost is not a bill** for Claude Pro/Max subscribers. TokenFerret does not convert cost
into subscription usage.

## 4. Context attribution (estimated, reconciled)

Claude Code does not log the exact model input. TokenFerret reconstructs each request's prompt from what
the transcript shows. It then reconciles that reconstruction with the measured prompt size of every
request.

### 4.1 Content items

Each piece of content entering a thread's context becomes an item with a category. Categories form a
hierarchy, but only the leaves hold values, so parents are never double-counted.

* **System prompt & tool definitions:** the hidden request prefix, plus deferred-tool, agent-listing and
  MCP-instruction deltas.
* **Project instructions & memory:** `instructions` attachments (CLAUDE.md and memory files).
* **User prompts:** typed prompts, slash-command invocations and queued prompts.
* **Assistant responses:**
  * *text & tool calls:* visible text plus tool-call JSON
  * *retained thinking:* see 4.3
* **Tool results:**
  * *file reads* (Read, @-mentioned files, file-change notices)
  * *file edit results*
  * *terminal output*, split into tests, builds/lint/typecheck, git diffs, shell searches and other
  * *Grep/Glob*
  * *web*
  * *MCP*
  * *subagent results*
  * *skills*
  * *other*
* **Injected context:** system reminders, hook output, local command output, task notifications.
* **Compaction summaries.**
* **Unattributed.**

Terminal output is classified from the command text, for example `vitest` → test, `tsc` → build,
`git diff` → git diff and `rg` → search. Classification is heuristic.

### 4.2 Token estimation

Item sizes start as a heuristic estimate:

* prose: about 3.9 characters per token
* code, JSON and logs: about 3.2 characters per token (more than 8% symbol characters)
* CJK text: about 1 character per token
* images: (width × height) / 750, or about 1,600 tokens when the size is unknown

These estimates are then **calibrated**:

* **Interval calibration.** Between two consecutive requests in a thread, the growth of the measured
  prompt (Δ = prompt(n) − prompt(n−1)) is the authoritative size of everything introduced in between.
  When Δ is between 0.5× and 2× the summed estimates, the items are scaled so they sum exactly to Δ
  and are marked *calibrated*. Only the split *between* items in one interval remains estimated. The
  interval total is measured.
* **Out of bounds.** When the ratio falls outside those bounds (context clearing, dropped thinking,
  model switches), raw estimates are kept. Positive excess goes to *unattributed*, and a shrinking
  prompt is recorded as a context-reduction event.
* **Growth with nothing logged.** Prompt growth with no logged items becomes *unattributed* ("unlogged
  context growth").
* **First request.** The hidden prefix equals the first request's prompt minus its visible items. When
  a `prompt_snapshot` is logged, the prefix is split into system prompt, built-in tool definitions and
  MCP tool definitions, in proportion to their character sizes. The split is calibrated jointly with
  the visible items, so the total equals the measured prompt.
* **After a compaction**, the prefix carries over. The compaction summary and new items are calibrated
  against prompt − prefix.

`calibratedShare` reports the fraction of introduced tokens that were calibrated. It is typically
60–95% on real sessions.

### 4.3 Retained thinking

Thinking text is not logged verbatim, but `thinking_tokens` is reported per response. When the
previous response contained thinking, no new user turn intervened, and Δ exceeds the visible
estimates, the excess is attributed to *retained thinking*, up to the reported thinking tokens. This is
an inference and is marked uncalibrated.

### 4.4 Positional cost attribution

For every request, the reconstructed prompt is laid out in order (prefix first, then items oldest to
newest) and mapped onto the request's measured cache ranges:

```
[0, cache_read)                         → billed at cache-read rate
[cache_read, cache_read + cache_write)  → billed at cache-write rate (5m/1h blend of that request)
[cache_read + cache_write, prompt)      → billed at base input rate
```

This is how prompt caching works: a prefix match is read from the cache, newly appended content is
written, and anything after the last breakpoint is uncached. Each item therefore receives an exact
share of that request's token types and input cost.

Reconstruction and measurement are reconciled per request:

* If the reconstruction is smaller than the measured prompt, the remainder becomes an *unattributed*
  segment at the end.
* If it is larger, non-prefix items are scaled down for that request.

As a result, the sum of attributed tokens over all categories equals total prompt tokens exactly, and
attributed cost equals the measured input-side cost exactly. The test suite and real sessions both
check this identity. Output cost is reported separately as *output generation*.

### 4.5 The views

These are different measurements. The analytics report shows Share (processed), Now and Cost side by side; `tokenferret export` includes all four:

| View | Definition |
| --- | --- |
| Now (current footprint) | Attributed tokens in the main thread's last request |
| Added (newly introduced) | Calibrated size of items when they entered context |
| Processed (cumulative) | Σ over requests of each item's tokens, including cache reads |
| Cost | Σ of positional cost shares |

A category holding 30% of the current context does not necessarily account for 30% of cost. Content
introduced early and kept for many requests costs more than its footprint suggests. Content that was
compacted away costs less.

## 5. Token amplification

For each item:

* **inclusions** = the number of subsequent requests in its thread that contained it, until a
  compaction removes it (`removedBy: "compaction"`)
* **cumulative tokens** = Σ tokens over those inclusions
* **amplification** = cumulative ÷ original tokens

The cached and uncached contributions, and the cost, come from the positional mapping in 4.4.

The assumption is that content stays in context until compaction. Claude Code features that clear old
tool results or drop thinking are not logged item by item. Where they shrink the prompt, the per-request
scaling in 4.4 keeps totals correct, but item-level lifetimes can be overstated. Hotspots carry a
confidence level based on how much of their content was calibrated (high ≥ 80%, medium ≥ 40%,
otherwise low).

## 6. Hotspots and repeated reads

Hotspots group items by operation and are ranked by attributed cost:

* the normalised command key for shell commands (`npm test`, `git diff`, `pytest`)
* the file path for reads
* the tool name for MCP tools
* the prefix components

Repeated reads are matched on file path + requested range, and compared by a SHA-1 content
fingerprint held only in memory. A re-read counts as **unchanged** only when its content is identical
*and* no compaction occurred in between. Re-reads after a compaction are counted separately as
legitimate. The wasted cost reported is the attributed cost of the unchanged re-reads.

## 7. Context window analytics

* **Measured:** context size per request (prompt + output), peak, growth per request since the last
  compaction, and compaction pre-tokens (from `compactMetadata`).
* **Post-compaction size:** the first main-thread request after each boundary.
* **Window size:** the status line's `context_window_size` when captured. Otherwise the model's default
  in Claude Code, or 1M if a larger prompt was observed. Auto-compaction can trigger before the window
  is full.
* Context capacity is never conflated with subscription usage.

## 8. Cache analytics

* **Hit ratio** = cache reads ÷ (uncached + cache reads + cache writes). The denominator is all prompt
  tokens.
* A **cache rebuild** is a request after the first whose cache write exceeds 20k tokens and 50% of its
  prompt. Causes are inferred:
  * a compaction immediately before: strong evidence
  * a model change: strong evidence
  * an idle gap longer than the cache TTL (5 or 60 minutes, from the dominant write type): strong
    evidence
  * otherwise "unknown — possibly a change to system prompt, tools or instructions": weak evidence

  These are correlations, not proof.
* The uncached-share drift compares the first and second halves of the main thread.

## 9. Recommendation rules

The engine (`src/optimise/engine.ts`) is deterministic and makes no LLM calls. Each rule fires only on
thresholds over session evidence:

| Rule | Fires when |
| --- | --- |
| Excessive terminal output | Shell output ≥ 15% of attributed input cost, or a single output ≥ 8k tokens while shell output ≥ 5% |
| Verbose test and build logs | Test + build logs ≥ 8% of input cost, or a single log ≥ 5k tokens |
| Large Git diffs | Diffs ≥ 5% of input cost, or a single diff ≥ 5k tokens |
| Large research and tool outputs | Web/MCP/Grep/Glob ≥ 15%, or a single result ≥ 10k tokens while ≥ 3% |
| Redundant file reads | ≥ 3 unchanged re-reads, or ≥ 5k redundant tokens |
| Large whole-file reads | Any full-file Read ≥ 10k tokens |
| Tool-definition overhead | MCP tool definitions ≥ 5k tokens per request, or ≥ 2 configured MCP servers unused in the session |
| Large instruction files | Main-thread instructions ≥ 5k tokens, or skills ≥ 10k tokens |
| Cache performance | ≥ 2 cache rebuilds (each ≥ 20k tokens and > 50% of the prompt re-written), or second-half uncached share ≥ 2× the first half and ≥ 5 points higher |
| Excessive context growth | Average prompt ≥ 150k tokens over ≥ 30 requests, or peak ≥ 60% of the window, with ≥ 10 user prompts |
| Subagent consumption | Subagents ≥ 25% of session cost, or ≥ 5 subagents of one type while subagents are ≥ 10% |
| Expensive model usage | Subagents on Fable/Mythos/Opus costing ≥ 10% of the session |

**Savings estimates.** Savings are shown only where they can be defended. Each is labelled as an upper
bound or a counterfactual:

* *Output caps:* for each matching item, the attributed cost × (tokens − cap) / tokens.
* *Redundant reads:* the attributed cost of unchanged re-reads.
* *Model choice:* the same token counts priced at Sonnet 5.5 rates, noting that real counts and quality
  would differ.

Recommendations overlap, so their savings must not be added together, and the report says so. Context
growth and cache advice give qualitative impact only.

**Ranking.** Score = 2 × impact weight + confidence weight, with high = 3, medium = 2, low = 1.
Priority is high when the score is ≥ 8, medium when ≥ 6, and low otherwise.

TokenFerret checks local configuration so it does not recommend tools already installed: RTK (hook
command or binary on PATH), Context Mode (plugin or MCP server), Serena, MCP tool search and Code Mode
flags. It recommends changes only. It never installs anything or modifies configuration.

## 10. Subscription usage

The only data source is the `rate_limits` object that Claude Code passes to status line commands
(v2.1.80+, subscribers only):

* `five_hour.used_percentage`
* `seven_day.used_percentage`
* `resets_at`

When the TokenFerret status line (or `--wrap`) is installed, each update is saved locally. A change
history is kept so the consumption rate (%/hour over the last hour of the current window) and the time
to reach the limit can be estimated, both labelled estimated. Otherwise subscription usage is reported
as **unavailable**. TokenFerret does not use private endpoints, read OAuth tokens or estimate plan
allowances in tokens.

## 11. Confidence classifications

* **Measured:** request usage, cost computed from it, context size per request, compaction pre-tokens,
  cache metrics, and rate limits from the status line.
* **Estimated:** category attribution, amplification and lifetimes, positional cost shares, hotspots,
  redundant-read cost, the hidden prefix split, retained thinking, and consumption rate.
  * *High confidence:* ≥ 80% of the content was calibrated against measured growth.
  * *Medium:* ≥ 40%.
  * *Low:* otherwise, or inferred from correlations.
* **Unavailable:** subscription usage without status-line capture, and anything Claude Code does not log.

## 12. Known sources of error

1. **Requests Claude Code does not log are invisible:** the compaction summarisation call, WebFetch's
   internal summarisation, title generation and similar background calls. Session cost is therefore a
   lower bound.
2. **The heuristic tokenizer** affects the split within uncalibrated intervals. Calibrated intervals
   have measured totals.
3. **Undocumented transcript records** (`prompt_snapshot`, `attachment`, `compact_boundary`) may change
   between Claude Code versions. Missing records degrade to inferred values rather than errors.
4. **Context editing.** Thinking blocks dropped or old tool results cleared are not logged item by
   item, so item lifetimes may be overstated, although totals stay reconciled.
5. **Branching.** Rewound or branched conversations (rewind or edited messages) are replayed in file
   order.
6. **Pricing** is a static snapshot. Batch discounts, regional cloud pricing and negotiated rates are not
   modelled.
7. **Command classification** relies on regular expressions and can misclassify unusual commands.
