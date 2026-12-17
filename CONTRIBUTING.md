# Contributing to TokenFerret

Thanks for helping. TokenFerret is small on purpose, so changes that keep it simple, local and privacy-safe are the easiest to merge.

## Prerequisites

- Node.js 22.13 or later (TokenFerret uses the built-in `node:sqlite` module). `.nvmrc` pins 22.
- npm.
- Claude Code, if you want to try the plugin.

## Setup

```sh
npm ci
```

`prepare` runs the build, so `npm ci` leaves a working `dist/` behind.

## Tests and checks

```sh
npm run typecheck
npm test
```

CI runs both on Ubuntu, Windows and macOS for Node 22 and 24.

## Trying the CLI locally

```sh
npm run build
node dist/cli.js analytics
node dist/cli.js optimise
```

## Trying the plugin locally

```sh
claude --plugin-dir ./plugin
```

Then run `/analytics` or `/optimise` inside Claude Code. The hook answers these locally, so no model request is made.

## The plugin/dist rule

`plugin/dist/` is committed on purpose. The plugin is installed straight from the repository and must run without a build step.

After changing anything in `src/`:

1. Run `npm run build`.
2. Commit the updated `plugin/dist/` with your change.

CI fails if `plugin/dist/` does not match a fresh build.

## Changing the mascot

Token Ferret's artwork lives in `assets/token-ferret/`:

- `reference.png` is the approved character sheet. `npm run mascot:extract` cuts its frames out (removing the background, labels and frame numbers, copying pixels 1:1 and lining every frame up on one ground row) into `idle.png`, `searching.png`, `success.png` and `error.png`, and writes `animations.json`. Frame timings are set in `scripts/extract-ferret.mjs`.
- `npm run mascot` rebuilds what is derived from the strips: the terminal frames in `src/mascot/frames.ts` (one third size, indexed palette) and the README SVGs. CI fails if they are out of date.
- `npm run mascot:preview` serves `preview.html` on localhost: every state, manual controls, frame guides, an onion skin and measured timing.

Commit the regenerated files with your change. Preview the terminal version with `node dist/cli.js mascot`.

## Adding a pricing entry

Pricing lives in `src/core/pricing.ts`.

1. Add an entry with `effectiveFrom`, the rates, a `source` URL and `verified` set only when you have checked the source.
2. Bump `PRICING_VERSION`.
3. Add or update a test that covers the new rates.
4. Note the change in `CHANGELOG.md`.

## Adding an optimisation rule

Rules live in the `RULES` array in `src/optimise/engine.ts`. Each rule needs an `id`, a detection description, its thresholds, the evidence it relies on and a confidence level.

1. Add the rule with a unique `id`.
2. Add tests in `test/` that cover a case where it fires and a case where it does not.
3. Explain the evidence in `docs/METHODOLOGY.md`.
4. Note the change in `CHANGELOG.md`.

Rules must be deterministic. No model calls and no randomness.

## Privacy rules

These are enforced by `test/privacy.test.ts`.

- Never store or print raw prompts, file contents, tool output or secrets.
- Store and print labels (redacted through `src/core/redact.ts`) and numbers only.
- Treat transcripts as untrusted input.
- No network calls at runtime.

## Code style

- TypeScript in strict mode, ESM modules.
- No runtime dependencies. A new dependency needs a clear case: it must solve a problem the standard library cannot reasonably solve, be actively maintained, and be justified in the PR description. Dev dependencies face a lower bar but still need a reason.
- Keep the hook path fast. `src/hook.ts` must check the prompt before importing anything heavy, and must never block prompts it does not own.
- Keep changes focused. Avoid drive-by refactors.

## Commits and pull requests

- Use short, imperative commit messages.
- Keep each PR to one logical change.
- Fill in the PR template, including the checklist.
- Describe any change to measurement or pricing in the PR, with the source you used.

## Architecture and method

- `docs/ARCHITECTURE.md` describes the modules and data flow.
- `docs/METHODOLOGY.md` explains how each number is derived.
- `docs/transcript-format.md` documents what the parser expects.
