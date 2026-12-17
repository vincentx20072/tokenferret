# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
- SQLite history stored under `~/.tokentr`.
- JSON and CSV export.
- Standalone `tokentr` CLI.
