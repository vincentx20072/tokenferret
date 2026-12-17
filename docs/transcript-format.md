# Claude Code transcript log format (structural survey)

Scope: every `*.jsonl` under the developer's `~/.claude/projects/` (150 files, 538.8 MB, 91,576 lines; Claude Code 2.1.318–2.1.351). Survey was structural only; no content was recorded. Project folders are referred to generically.

## 1. Layout

| Kind | Path pattern (relative to projects root) | Files | Bytes |
|---|---|---|---|
| Main session | `<proj>/<sessionId>.jsonl` | 66 | 478.3 MB (largest 90.8 MB) |
| Subagent | `<proj>/<sessionId>/subagents/agent-<agentId>.jsonl` | 84 | 60.5 MB (largest 10.7 MB) |

- 26 project folders; 17 sessions have a `<sessionId>/` subfolder with subagents; max 28 subagent files in one session.
- Main files: 6 to 8,487 lines (largest). Subagent files: median 43 lines, max 379.
- Non-jsonl siblings that a parser should ignore: `<sessionId>/subagents/agent-<id>.meta.json` (84), `<sessionId>/tool-results/*.txt|*.png|*.pdf` (tool output spill files), `memory/*.md` (memory notes), `model-calls/calls.jsonl.record` (7), `<sessionId>/precompact.json`, `custom-title.json`.
- A subagent file's `sessionId` field is the parent session id, not the agent id. 6,399 subagent records matched the parent folder name; 49 did not (unexplained, likely forked/continued sessions).
- A main file's `sessionId` always equals its file name (0 mismatches).
- Sessions spanning multiple main files exist (resumed/continued sessions copy history; see section 3).

## 2. Record types

Top-level `type` values (all files, counts of lines):

- Conversation: `assistant` 21,472; `user` 11,838; `system` 561; `attachment` 6,344
- Bookkeeping: `queue-operation` 2,241; `last-prompt` 4,797; `ai-title` 4,716; `session-owner` 4,822; `atis-latch` 4,820; `mode` 2,355; `permission-mode` 1,844; `file-history-snapshot` 923; `file-history-delta` 892; `tools-used` 454; `cost-state` 86; `pr-link` 251; `derived-from` 36; `agent-name` 49; `custom-title` 8; `continued-in` 2; `frame-link` 133; `artifact-comment-monitor` 32; `artifact-autoreact-ledger` 44; `data-flow-incomplete` 9
- Request-logging family (not conversation; no `usage` on any of them): `api-request` 8,324; `api-request-blob` 5,429 (full request-body snapshots with message/content/tool_addition/tool_removal blocks); `api-request-shape` 255; `api-request-route` 1,499; `call-started` 92; `data-flow-records` 7,248 (`v`, `records`, `snapshot`)

There is **no `summary` record type** in this corpus. Compaction summaries appear as `user` records with `isCompactSummary: true`.

`system` subtypes: `api_error` 160, `turn_duration` 256, `away_summary` 72, `informational` 27, `compact_boundary` 41, `local_command` 4, `agents_killed` 1.

Top-level keys per type (frequency = number of lines containing the key):

- `assistant`: parentUuid, isSidechain, message, uuid, timestamp, type, sessionId, version, cwd, gitBranch, userType, entrypoint, requestId (21,454), slug, agentId (1,999), thinkingDurationMs, thinkingDisplay, requestId, requestedModel, requestRef, apiBlockIndex, promptCacheRequested, advisorModel, effort, perTurnEffort, madeBy, toolInputStreamMs, wireToolInputs, serverClassifierRequest, attributionAgent, attributionSkill, attributionMcpServer, attributionMcpTool, apiError, apiErrorParams, apiErrorStatus, apiErrorType, apiErrorCode, error, isApiErrorMessage, failedResponseHadNoToolCall, quotaLimits, streamCutCause, supersedesLimitRefusals, sessionKind, truncatedAfterOutput, forkedFrom, toolLimits, dataFlowOn, staysIfReplyIsCut, wireIngestContext, session_id, requestSessionId
- `user`: parentUuid, isSidechain, message, uuid, timestamp, type, sessionId, version, cwd, gitBranch, userType, entrypoint, promptId, permissionMode, origin, promptSource, turnOrigin, turnPosition, toolUseResult (10,146), sourceToolAssistantUUID, permissionDecision, serverClassifierContext, sandboxed, toolResultScreened, slug, agentId, isMeta (256), isCompactSummary (41), isVisibleInTranscriptOnly, toolEndsTurn, toolDenialKind, mcpMeta, mcpCallNotReadOnly, invokedSkill, usageLimitNote, brief, imagePasteIds, sourceToolUseID, queueSkipAttachments, queueSkipSlashCommands, turnCompanion, dataFlowOn, toolLimits, session_id, forkedFrom
- `system`: parentUuid, isSidechain, type, subtype, uuid, timestamp, sessionId, version, cwd, gitBranch, content (144, `informational`/`local_command`), level, durationMs, messageCount (turn_duration), isMeta, logicalParentUuid, compactMetadata (41), error, retryInMs, retryAttempt, maxRetries, source (api_error), pendingBackgroundAgentCount, commandRun, slug
- `attachment`: parentUuid, isSidechain, attachment (object, has its own `type`), type, uuid, timestamp, sessionId, version, cwd, gitBranch, rendered, renderedRole, renderedBesideToolResult, renderedInHumanTurn, slug, agentId, toolLimits, session_id, forkedFrom
- `file-history-snapshot`: type, messageId, snapshot {messageId, trackedFileBackups, timestamp}, isSnapshotUpdate
- `queue-operation`: type, operation (enqueue/remove/dequeue), timestamp, sessionId, content, reason, commandUuid, deliveryId, stoppedTaskId
- `last-prompt`: type, lastPrompt, leafUuid, sessionId, explicit
- `ai-title`: type, aiTitle, sessionId; `custom-title`: type, customTitle, sessionId; `agent-name`: type, agentName, sessionId
- `tools-used`: type, tools, sessionId
- `cost-state`: type, sessionId, totalCostUSD, totalAPIDuration, totalAPIDurationWithoutRetries, totalToolDuration, totalLinesAdded, totalLinesRemoved, totalDuration, startTime, modelUsage, hasUnknownModelCost
- `mode`: type, mode, sessionId; `permission-mode`: type, permissionMode, sessionId; `session-owner`: type, accountUuid, organizationUuid, sessionId, via
- `file-history-delta`: type, messageId, snapshotMessageId, trackingPath, backup, timestamp
- `pr-link`: type, sessionId, prNumber, prUrl, prRepository, timestamp
- `derived-from`: type, v, sessionId, sessions; `continued-in`: type, timestamp, sessionId, continuedInSessionId

Subtype rule for compaction: `system` with `subtype: "compact_boundary"`.

## 3. Assistant records (the usage source)

- `message` keys: id, type ("message"), role ("assistant"), model, content, container, stop_reason, stop_sequence, stop_details, usage, input_transformations (21,433), diagnostics, context_management, safeguard_results (5).
- Models: `claude-opus-5-5` 20,945 lines; `claude-haiku-5-5` 441; `claude-fable-5-2` 47; `<synthetic>` 39 (API error placeholders, `isApiErrorMessage: true`).
- stop_reason: `tool_use` 19,997; `end_turn` 1,428; `stop_sequence` 35; `null` 12.
- Every assistant record has a `message.usage` object (0 missing). The 39 `<synthetic>` records have null values for `usage.output_tokens_details`, `service_tier`, `inference_geo`, `iterations`, and `fallback_credit`.

### usage keys

| Path | Type | Notes |
|---|---|---|
| `input_tokens` | number | |
| `output_tokens` | number | |
| `cache_creation_input_tokens` | number | |
| `cache_read_input_tokens` | number | |
| `cache_creation` | object | `ephemeral_5m_input_tokens`, `ephemeral_1h_input_tokens` (numbers) |
| `server_tool_use` | object | `web_search_requests`, `web_fetch_requests` (numbers) |
| `output_tokens_details` | object | `thinking_tokens` (number) |
| `iterations` | array | 21,429 non-empty, 29 empty, 51 absent. Each element is `{type:"message", input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cache_creation}`. **Top-level usage equals the sum of iterations on all 21,429 non-empty records**, so do not add iterations on top. |
| `service_tier` | string | always `standard` |
| `speed` | string | always `standard` |
| `inference_geo` | string | always `global` |
| `fallback_credit` | null | only null values seen |

### Dedup rule (critical)

- 21,472 assistant lines map to **7,956 unique `message.id`** values.
- 1,200 ids appear once. 6,756 ids appear on 2 to 5+ lines (2:2,472; 3:2,940; 4:801; 5+:543).
- Across every multi-line group, `usage` is **identical on every line**, including `output_tokens`. `output_tokens` never changed across the group. The final-line value is the same as the first-line value. Content-array length is also identical per line (consistent with one content block per line; the streaming split is inferred, not verified block-by-block).
- Consequence: **count usage once per `message.id`**. Naively summing all assistant lines overcounts about 2.7x.
- 48 message ids appear in more than one main file (44 main/main, 4 sub/sub), which is consistent with resumed sessions copying history. Dedup must be global across files, not per file.
- 263 `uuid` values appear more than once across files, on user (71 pairs), attachment (65), assistant (114), and system (13) records. Dedupe by `uuid` as well.
- Content for a single message is spread across its lines, so reconstruct a message by concatenating the content blocks of its lines.

## 4. Content blocks

- Assistant content is always an array: `thinking` 7,697 (keys type, thinking, signature); `text` 3,217; `tool_use` 10,568 (keys id, name, input, caller).
- User content is a string in 798 records and an array in 16,469. Array blocks: `tool_result` 10,565 (keys tool_use_id, type, content, is_error on 6,525), `text` 655, `image` 46, `document` 4.
- The `api-request-blob` family uses the same block types but is request snapshots; ignore it for usage.

tool_use names (call counts): Bash 7,939; Edit 2,827; Read 1,398; Write 1,274; PowerShell 1,024; WebFetch 343; TaskStop 178; ToolSearch 96; Grep 161; WebSearch 137; Agent 100; SendMessage 69; Artifact 78; SubagentHandback 78; Skill 22; AskUserQuestion 11; Glob 16; Monitor 7; ListAgents 6; PushNotification 2; CronList 1; SendFeedback 1.

MCP servers (prefix only, `mcp__<server>__`): `mcp__claude-artifacts` (32 calls), `mcp__claude_ai_Claude_Docs` (18), `mcp__plugin_claude-platform_docs` (11).

## 5. `toolUseResult` (top-level on `user` records, 10,146 of 10,565 tool_result records)

Key sets per tool, joined to the tool_result via `tool_use_id` (keys only):

- Bash: object {stdout, stderr, interrupted, isImage, noOutputExpected} plus optional {bashEditDiff, backgroundTaskId, backgroundOutputPath, backgroundCwdHint, persistedOutputPath, persistedOutputSize, returnCodeInterpretation, timedOutAfterMs, gitOperation, hiddenRunFailure, staleReadFileStateHint, subagentCapApplied}. Also a plain string in 189 records.
- PowerShell: same shape as Bash (stdout, stderr, interrupted, isImage; sometimes backgroundTaskId, timedOutAfterMs). String in 70.
- Read: object {file, type}. String in 6.
- Edit: object {filePath, oldString, newString, originalFile, structuredPatch, replaceAll, userModified}, plus contentNotInModelContext (750) or staleRecovered (21). String in 5.
- Write: object {content, filePath, originalFile, structuredPatch, type, userModified}, sometimes memdirStamped.
- Grep: object {mode, numFiles, filenames, numLines, totalLines, content}, sometimes appliedLimit or cwd.
- Glob: object {filenames, numFiles, durationMs, truncated, totalMatches, countIsComplete, cwd}.
- WebSearch: object {query, results, durationSeconds, searchCount}.
- WebFetch: object {url, code, codeText, bytes, durationMs, result}.
- Agent: object {agentId, agentType, status, content, prompt, resolvedModel, totalTokens, totalToolUseCount, totalDurationMs, toolsUsed, toolStats, usage, handback, handbackReport, canContinueAgent, ...} or a launch variant {agentId, isAsync, outputFile, description, status, ...}.
- TaskStop: object {task_id, task_type, command, message}. SendMessage: object {success, message, pin, queuedForAgent, resumedAgentId} variants. SubagentHandback: {success, message}.
- Skill: {commandName, success, allowedTools}. ToolSearch: {query, matches, total_deferred_tools}. Monitor: {taskId, timeoutMs, persistent}. ListAgents: {listing, notes, sections}. CronList: {jobs}.
- Artifact: {quickstart} or {artifact_id, url, version, files_written, ...}.
- MCP tools: array of content items with keys [type, text] (or [source, type] for read calls).

## 6. Compaction

- `system` records with `subtype: "compact_boundary"`: 41. Top-level keys: parentUuid, logicalParentUuid, isSidechain, type, subtype, content, level, compactMetadata, uuid, timestamp, userType, entrypoint, cwd, sessionId, version, gitBranch, slug, dataFlowOn (34); rare: isMeta (5), agentId (1), toolLimits (1).
- `compactMetadata` keys: trigger (always `auto` in observed data), preTokens (41), postTokens (41), cumulativeDroppedTokens (41), durationMs (41), preservedSegment (41), preservedMessages (41), preCompactOrganizations (40), preCompactOrganizationsCoverStart (40), preCompactDiscoveredTools (27), runningTurnSends (22), runningTurnPrompt (23), precomputed (16), preCompactArtifactReadVersions (4), preCompactNoAgentMessagedLast (1).
- `isCompactSummary: true`: 41 `user` records (the summary that follows the boundary). They also carry `isVisibleInTranscriptOnly: true` (41).
- Use `preTokens` and `postTokens` from compactMetadata to report compaction savings.

## 7. Boolean flags (top-level, true / false counts)

- `isSidechain`: true 4,644; false 35,571 (sidechain = subagent records; all 84 subagent files)
- `isMeta`: true 256; false 365
- `isCompactSummary`: true 41
- `isApiErrorMessage`: true 39 (all on `<synthetic>` assistant records)
- `isVisibleInTranscriptOnly`: true 41
- `isSnapshotUpdate`: false 923 (file-history-snapshot)
- `sandboxed`: false 6,451; `dataFlowOn`: true 33,433; `toolResultScreened`: false 4,673; `echoWireToolInputs`: true 5,469
- `staysIfReplyIsCut`: true 800; `toolEndsTurn`: true 78; `toolDenialAskedLater`: true 2; `toolDenialBeforeRun`: true 5; `failedResponseHadNoToolCall`: true 35; `interruptedByCancel`: true 2; `interruptedBySendNow`: true 1; `truncatedAfterOutput`: true 4; `renderedBesideToolResult`: true 143; `queueSkipAttachments`: true 141; `queueSkipSlashCommands`: true 23; `queueTranscriptOnly`: true 17; `turnCompanion`: true 119; `ownNote`: true 4; `explicit`: true 1; `hasUnknownModelCost`: false 86

## 8. Other record types

See section 2 for keys. Key points for a parser:

- `file-history-snapshot` and `file-history-delta` are backup bookkeeping; not usage.
- `attachment` carries a nested `attachment.type` (e.g. `environment`) and is 6,344 lines.
- `api-request*` and `data-flow-records` are a logging layer with full request bodies; no `usage` field. Ignore them to avoid huge reads.

## 9. Version, identity, presence

- `version`: 19 distinct values, 2.1.318 to 2.1.351 (ordering by numeric semver and by string agree for this set).
- `entrypoint`: `cli` and `claude-vscode`. `userType`: `external` only. `permissionMode`: `auto` and `default`.
- Presence counts (lines): sessionId 89,761; timestamp 52,405; version 48,794; cwd 40,215; gitBranch 40,215; uuid 40,215; isSidechain 40,215; userType 40,215; entrypoint 40,215; parentUuid 40,025 (plus 190 with null); message 38,739; requestId 21,454; slug 17,692; agentId 6,352.
- Sessions: 66 main sessions (one main file per session id, plus resumed/copied files in some cases). Subagent `agentId` appears in both the record and the file name.

## 10. Anomalies

- **Malformed lines: 42** (25 in main files, 17 in subagent files). Lengths 163 to 26,077 chars, median about 1,500. 13 look complete (start with `{`, end with `}`) and fail JSON.parse, probably from raw control characters or invalid escapes (not verified). The other 29 are fragments. Parser should skip and log them, not abort.
- Trailing truncated line in any file: 0.
- Blank lines: 5.
- Maximum line length: 7.5 M characters (large inline tool output or images). Stream with readline, do not load whole files.
- `<synthetic>` assistant records: 39. These have null usage fields. Exclude them from token totals (or count them as zero).
- Subagent records with a sessionId that differs from the parent folder: 49.
- Duplicate message ids across files: 48. Duplicate uuids across files: 263.
- Subagent meta files (`.meta.json`) exist alongside subagent jsonl files; not jsonl, so a glob for `*.jsonl` avoids them.
- Full corpus streams in about 25 s with Node readline.

## 11. Parser recommendations

1. Walk `projects/`, take all `*.jsonl`. Classify as subagent if the path contains `/subagents/`; the parent session is the folder name above it.
2. Stream each file line by line; skip blank and unparseable lines (count them).
3. Keep `type === "assistant"` with `message.usage`. Skip `model === "<synthetic>"` for totals.
4. Dedupe by `message.id` across all files (usage counted once per id). Use the top-level `usage` fields; ignore `iterations`, `cache_creation` totals are already included in top-level fields.
5. Subagent usage: decide whether it rolls up to the parent session (records have `isSidechain: true`, `agentId`).
6. Compaction: `system.subtype === "compact_boundary"`; use `compactMetadata.preTokens`/`postTokens`.
7. Tool stats: `message.content[].name` on assistant; join results via `tool_use_id`; `toolUseResult` per-tool shapes in section 5.
8. Ignore `api-request*`, `data-flow-*`, and bookkeeping types unless you need them.
