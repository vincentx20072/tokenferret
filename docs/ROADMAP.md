# Roadmap

TokenFerret grows in stages. Each stage has one objective, and nothing here is a commitment or a date. Every stage must respect the measurement rules in [METHODOLOGY.md](METHODOLOGY.md) and the principles at the end of this page.

| Stage | Focus | Objective | Status |
|---|---|---|---|
| V0.1 — MVP | Usable analytics report | Validate demand | Done |
| V0.2 — Optimise | Evidence-based recommendations | Deliver actionable value | Done |
| V0.3 — Profiler | Granular attribution, token amplification, execution tracing | Technical differentiation | Mostly done |
| V0.4 — Adaptive | Personalised recommendations, learning from history | Retention | Started |
| V0.5 — Intelligence | Benchmarking and verified optimisation outcomes | Credibility | Planned |
| V1.0 — Teams | Organisation-wide analytics, shared optimisation knowledge | Sustainability | Planned |

The first release (0.1.0) ships V0.1, V0.2 and most of V0.3.

## V0.1 — MVP (done)

`/analytics` and the `tokenferret` CLI: measured tokens per request (deduplicated), API-equivalent cost, context window, cache performance, subscription usage through the status line, and local SQLite history.

## V0.2 — Optimise (done)

`/optimise`: twelve deterministic rules, each with its detection threshold, evidence, recommended actions, likely savings, trade-offs and confidence.

## V0.3 — Profiler (mostly done)

Done: attribution of processed input to 21 categories, calibrated against measured prompt growth; amplification per item; hotspots; repeated reads; subagent threads; compactions; cache-rebuild detection.

Remaining:

- **Execution trace.** A per-request timeline of what entered the context, what each request cost, and where compactions and cache rebuilds happened. Shipped as an export first (JSON, then Chrome trace format), so no new command is needed.
- **Estimated compaction cost.** The request that writes a compaction summary is not logged. Report an explicitly estimated cost for it, kept apart from measured cost.
- **Incremental parsing.** `core/lines.ts` can already start at a byte offset. Use it so live sessions re-read only what was appended.

## V0.4 — Adaptive (started)

Done: history across sessions, trends, and findings that recur session after session.

Next:

- **Personal baselines.** Compare a session with your own typical sessions for the same project (for example "test output is 3× your usual"), instead of fixed thresholds alone.
- **Per-project thresholds.** Let a project override rule thresholds through a configuration file, with the defaults unchanged.
- **Recurring-finding escalation.** Raise the priority of a recommendation you keep triggering, and lower one you have already acted on.

## V0.5 — Intelligence (planned)

- **Verified outcomes.** When a recommendation stops firing, compare comparable sessions before and after to estimate whether the change actually saved tokens. Results are labelled as observational, not controlled.
- **Benchmarks.** Optional, opt-in comparison against published or community reference figures for similar workloads. Off by default.
- **More agents.** Adapters for Codex, OpenCode and others through the existing `AgentAdapter` interface.

## V1.0 — Teams (planned)

- **Opt-in aggregation.** Teams export anonymised, redacted session summaries (numbers and rule identifiers, never content) to a store they control.
- **Shared knowledge.** Organisation-wide hotspots, recurring findings and the recommendations that worked.

## Principles

These hold at every stage.

- **Local-first by default.** The default install makes no network calls. Anything that sends data anywhere is opt-in, clearly labelled and off by default.
- **No content leaves the machine.** Only numbers, rule identifiers and redacted labels are ever stored or shared.
- **Measured before estimated.** Estimates are always marked as estimates and never mixed with measured figures.
- **No automatic changes.** TokenFerret does not install tools or edit Claude Code configuration. It recommends; you decide.
- **No credentials.** TokenFerret does not read API keys, OAuth tokens or account details.
