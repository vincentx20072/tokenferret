# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Token Ferret is redrawn from the approved character sheet (`assets/token-ferret/reference.png`), with four states: idle, searching, success and error. `processing` and `discovery` are gone: analysis shows searching, and success plays once (finding a token and stowing it in the satchel) before returning to idle. `mascotAnimation` and `MASCOT_GROUND` are new in the library API.
- Terminal frames are drawn in one synchronized write per frame, so lines never blank between frames.
- Token Ferret's frames are cut out more cleanly: the dark legs are no longer eaten into, the soft halo and coin glow no longer leave brown patches beside the ferret, and the success animation shows a pixel-art "!" instead of burst lines.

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
