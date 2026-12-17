# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Token Ferret is redrawn from the approved character sheet (`assets/token-ferret/reference.png`), with four states: idle, searching, success and error. `processing` and `discovery` are gone: analysis shows searching, and success plays once (finding a token and stowing it in the satchel) before returning to idle. `mascotAnimation` and `MASCOT_GROUND` are new in the library API.
- Terminal frames are drawn in one synchronized write per frame, so lines never blank between frames.
- Token Ferret's frames are cut out more cleanly: the dark legs are no longer eaten into, the soft halo and coin glow no longer leave brown patches beside the ferret, and the success animation shows a pixel-art "!" instead of burst lines.
- `/analytics` and `/optimise` are answered by a `UserPromptExpansion` hook that acts only on TokenFerret's own plugin commands. The `UserPromptSubmit` hook is now a narrow safety net: it answers `/tokenferret:…`, or a bare `/analytics` with nothing after it when no project or user command or skill of that name exists. Your own `/analytics` command, and questions such as `/analytics why…`, are no longer intercepted.
- Attribution is linear in session length: a 16,000-request session without compaction is analysed in about 2 s instead of minutes. Hook timeouts are raised to 120 s.
- The fallback command files report the invoking session (`--session ${CLAUDE_SESSION_ID}`) and set `disable-model-invocation: true`, so the model cannot run them on its own.
- Responses copied into a forked or resumed session are left out of its totals and shown as "copied from session …".
- An unpriced model makes the cost headline read "n/a" or "≥ $X" instead of $0.0000, with the pricing table's date.
- A subscription snapshot whose window has reset since capture says so instead of showing stale figures as current; snapshots older than 15 minutes are labelled "last seen".
- Hooks always report their own session and never fall back to another project's.

### Fixed

- One unreadable subagent file no longer stops the whole report; it is skipped with a note.
- `FORCE_COLOR` no longer leaks colour codes into `--plain` output or hook reports.
- Unicode bidi and zero-width characters are stripped from labels (Trojan Source).
- Redaction covers `sshpass -p`, `*_secret_*_key <value>` and `-pass pass:<value>`.
- A UTF-8 byte-order mark no longer drops the first transcript line; UTF-16 transcripts and transcripts with no readable lines get a clear error.
- Corrupt token counts (negative, fractional or above 10⁹) are ignored and flagged.
- "1 request" instead of "1 requests"; a detached `HEAD` is no longer shown as the branch.

### Added

- Transparent sprite strips and `animations.json` in `assets/token-ferret`, a dependency-free `<token-ferret>` web component, and a development preview (`npm run mascot:preview`).

## [0.1.0] - 2026-12-17

### Added

- `/analytics` and `/optimise` plugin commands, answered locally by a UserPromptSubmit hook without a model request.
- Transcript parser with message-id deduplication and subagent support.
- API-equivalent cost from a versioned pricing table.
- Token attribution by category, calibrated against measured prompt growth.
- Hotspots and amplification analysis.
- Context window and cache analysis.
- Subscription usage via an optional status line.
- 12 deterministic optimisation rules.
- SQLite history stored under `~/.tokenferret`.
- JSON and CSV export.
- Standalone `tokenferret` CLI.
- Token Ferret, an original pixel-art mascot with idle, searching, processing, discovery, success and error animations. It appears only on interactive colour terminals while work is in progress, respects `--no-mascot`, `NO_COLOR`, CI and `TOKENFERRET_REDUCED_MOTION`, and ships as SVG and PNG artwork; `tokenferret mascot [state]` shows the poses.
