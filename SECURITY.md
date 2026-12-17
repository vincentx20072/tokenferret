# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities privately through the **Security** tab of this repository, using GitHub private vulnerability reporting. Include the TokenFerret version, your platform, and steps to reproduce. Do not include real transcripts or secrets in the report. A minimal synthetic transcript is ideal.

## Scope

In scope:

- The hook blocking or altering prompts it does not own.
- Transcript content leaking into stored data, exports, reports or logs.
- Path handling, such as reading or writing outside the expected locations.
- SQL injection or unsafe queries in the history store.
- Command execution or shell injection from transcript content or CLI input.
- Any network access at runtime.

Out of scope:

- Issues that require local write access to a user's own `~/.tokenferret` directory.
- Accuracy of cost estimates, which is a measurement question. Please open a regular issue for that.

## Design summary

- **Local only.** TokenFerret makes no network calls at runtime.
- **Read-only on transcripts.** Claude Code transcripts are read, never modified.
- **Scoped writes.** TokenFerret writes only under `~/.tokenferret` (or the directory set by `TOKENFERRET_HOME`). `tokenferret purge` deletes it.
- **Untrusted input.** Transcripts are treated as untrusted data, and the parser validates what it reads.
- **Minimal storage.** Only labels and numbers are stored. Raw prompts, file contents, tool output and secrets are not.
- **Best-effort redaction.** Labels pass through `src/core/redact.ts`, which removes common secret formats and terminal control characters, caps input length so crafted transcripts cannot cause catastrophic regex backtracking, and shows paths relative to the project or `~`. Exports omit absolute paths and the working directory. Redaction reduces risk but cannot guarantee that no sensitive text survives, so review exports before sharing them.
- **Private files.** On macOS and Linux, data directories are created with mode 0700 and files with 0600.
- **Narrow hook.** The hook only answers prompts that are exactly `/analytics` or `/optimise` (optionally `/tokenferret:`-prefixed) followed by whitespace or the end of the prompt; everything else passes through untouched. If TokenFerret cannot start at all, the prompt also passes through.
- **No automatic config changes.** `tokenferret setup` only prints instructions.
