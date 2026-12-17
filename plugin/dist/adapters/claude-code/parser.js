import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { estimateImageTokens, estimateTokens } from '../../core/tokens.js';
import { safeLabel } from '../../core/redact.js';
import { readLines } from '../../core/lines.js';
import { classifyAttachment, classifyTool } from './classify.js';
const fingerprint = (s) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const toMs = (ts, fallback) => {
    if (typeof ts === 'string') {
        const t = Date.parse(ts);
        if (!Number.isNaN(t))
            return t;
    }
    return fallback;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export function parseUsage(u) {
    if (!u)
        return { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 };
    const creation = num(u.cache_creation_input_tokens);
    const cc = u.cache_creation;
    let w5 = num(cc?.ephemeral_5m_input_tokens);
    let w1 = num(cc?.ephemeral_1h_input_tokens);
    // Older logs only have the aggregate: treat it as 5-minute writes (Anthropic default TTL).
    if (w5 + w1 === 0 && creation > 0)
        w5 = creation;
    // If the breakdown disagrees with the aggregate, trust the aggregate and keep the 1h share.
    if (creation > 0 && w5 + w1 !== creation)
        w5 = Math.max(0, creation - w1);
    return {
        input: num(u.input_tokens),
        cacheRead: num(u.cache_read_input_tokens),
        cacheWrite5m: w5,
        cacheWrite1h: w1,
        output: num(u.output_tokens),
    };
}
function textOf(content) {
    if (typeof content === 'string')
        return { chars: content.length, text: content, images: 0 };
    if (!Array.isArray(content))
        return { chars: 0, text: '', images: 0 };
    let text = '';
    let images = 0;
    for (const b of content) {
        if (!b || typeof b !== 'object')
            continue;
        if (b.type === 'text' && typeof b.text === 'string')
            text += b.text;
        else if (b.type === 'image')
            images++;
        else if (b.type === 'document')
            images += 1;
        else if (b.type === 'tool_reference' || b.type === 'search_result')
            text += JSON.stringify(b);
    }
    return { chars: text.length, text, images };
}
function renderedText(rendered) {
    if (typeof rendered === 'string')
        return rendered;
    if (!Array.isArray(rendered))
        return '';
    let s = '';
    for (const r of rendered) {
        if (typeof r === 'string')
            s += r;
        else if (r && typeof r.content === 'string')
            s += r.content;
        else if (r && Array.isArray(r.content))
            s += textOf(r.content).text;
    }
    return s;
}
function classifyUserText(text, isMeta) {
    const t = text.trimStart();
    if (t.startsWith('<command-name>') || t.startsWith('<command-message>')) {
        const m = /<command-name>([^<]*)<\/command-name>/.exec(t);
        return { category: 'user', label: `command ${safeLabel(m?.[1] ?? '', 40)}`, isPrompt: true };
    }
    if (t.startsWith('<local-command-stdout>') || t.startsWith('<local-command-caveat>') || t.startsWith('<local-command-stderr>'))
        return { category: 'injected', label: 'local command output', isPrompt: false };
    if (t.startsWith('<bash-input>'))
        return { category: 'user', label: 'shell (!) input', isPrompt: true };
    if (t.startsWith('<bash-stdout>') || t.startsWith('<bash-stderr>'))
        return { category: 'tool.terminal.other', label: 'shell (!) output', isPrompt: false };
    if (t.startsWith('<task-notification>'))
        return { category: 'injected', label: 'background task notification', isPrompt: false };
    if (t.startsWith('Base directory for this skill'))
        return { category: 'tool.skill', label: 'skill instructions', isPrompt: false };
    if (isMeta || t.startsWith('<system-reminder>'))
        return { category: 'injected', label: 'injected reminder', isPrompt: false };
    if (t.startsWith('[Request interrupted'))
        return { category: 'injected', label: 'interruption marker', isPrompt: false };
    return { category: 'user', label: 'user prompt', isPrompt: true };
}
function snapshotOf(att) {
    if (!Array.isArray(att.tools))
        return undefined;
    const sys = Array.isArray(att.systemPrompt) ? att.systemPrompt.reduce((n, s) => n + (typeof s === 'string' ? s.length : 0), 0) : 0;
    let builtinToolChars = 0;
    let mcpToolChars = 0;
    let builtinTools = 0;
    let mcpTools = 0;
    const servers = new Set();
    for (const t of att.tools) {
        const size = JSON.stringify({ name: t?.name, description: t?.description, input_schema: t?.schema ?? t?.input_schema }).length;
        const name = String(t?.name ?? '');
        if (name.startsWith('mcp__')) {
            mcpToolChars += size;
            mcpTools++;
            servers.add(name.split('__')[1] ?? '');
        }
        else {
            builtinToolChars += size;
            builtinTools++;
        }
    }
    return { systemChars: sys, builtinToolChars, mcpToolChars, builtinTools, mcpTools, mcpServers: [...servers] };
}
export async function parseSession(files) {
    const model = {
        agent: 'claude-code',
        sessionId: files.sessionId,
        project: files.project,
        files: [files.main, ...files.subagents],
        versions: [],
        startTime: Infinity,
        endTime: 0,
        threads: [],
        requests: [],
        userPrompts: 0,
        toolCalls: 0,
        toolCallsByName: Object.create(null), // keys come from the transcript
        subagentCalls: 0,
        compactions: 0,
        malformedLines: 0,
        duplicateLines: 0,
        skippedSyntheticMessages: 0,
        apiErrors: 0,
    };
    const versions = new Set();
    const seenUuid = new Set();
    const requestsById = new Map();
    const toolUses = new Map();
    const threads = new Map();
    const agentLinks = new Map();
    let itemSeq = 0;
    let lastTs = 0;
    const getThread = (id, isSubagent) => {
        let t = threads.get(id);
        if (!t) {
            t = { id, isSubagent, timeline: [] };
            threads.set(id, t);
        }
        return t;
    };
    const addItem = (thread, partial) => {
        const item = { id: itemSeq++, thread: thread.id, ...partial, estTokens: partial.estTokens ?? 0 };
        thread.timeline.push({ type: 'item', item });
        return item;
    };
    const processFile = async (file, defaultThread, isSubagentFile) => {
        if (!fs.existsSync(file))
            return;
        for await (const line of readLines(file)) {
            // Request-logging records carry no usage and can be several MB: skip without parsing.
            if (line.includes('"type":"api-request') && !line.includes('"type":"assistant"'))
                continue;
            let o;
            try {
                o = JSON.parse(line);
            }
            catch {
                model.malformedLines++;
                continue;
            }
            if (!o || typeof o !== 'object')
                continue;
            if (typeof o.uuid === 'string') {
                if (seenUuid.has(o.uuid)) {
                    model.duplicateLines++;
                    continue;
                }
                seenUuid.add(o.uuid);
            }
            const ts = toMs(o.timestamp, lastTs);
            if (ts)
                lastTs = ts;
            if (typeof o.version === 'string')
                versions.add(o.version);
            if (!model.cwd && typeof o.cwd === 'string')
                model.cwd = o.cwd;
            if (!model.gitBranch && typeof o.gitBranch === 'string' && o.gitBranch)
                model.gitBranch = o.gitBranch;
            if (ts && (o.type === 'user' || o.type === 'assistant')) {
                model.startTime = Math.min(model.startTime, ts);
                model.endTime = Math.max(model.endTime, ts);
            }
            const threadId = isSubagentFile ? defaultThread : o.isSidechain ? `sidechain:${o.agentId ?? 'legacy'}` : 'main';
            const thread = getThread(threadId, isSubagentFile || !!o.isSidechain);
            switch (o.type) {
                case 'assistant':
                    handleAssistant(o, thread, ts, file);
                    break;
                case 'user':
                    handleUser(o, thread, ts);
                    break;
                case 'attachment':
                    handleAttachment(o, thread, ts);
                    break;
                case 'system':
                    if (o.subtype === 'compact_boundary') {
                        model.compactions++;
                        const meta = (o.compactMetadata ?? {});
                        thread.timeline.push({ type: 'compaction', timestamp: ts, trigger: meta.trigger, preTokens: num(meta.preTokens) || undefined });
                    }
                    else if (o.subtype === 'api_error') {
                        model.apiErrors++;
                    }
                    break;
                default:
                    break;
            }
        }
    };
    const handleAssistant = (o, thread, ts, file) => {
        const msg = o.message;
        if (!msg)
            return;
        if (msg.model === '<synthetic>' || o.isApiErrorMessage) {
            model.skippedSyntheticMessages++;
            return;
        }
        const id = typeof msg.id === 'string' ? msg.id : `${o.requestId ?? ''}:${o.uuid ?? ts}`;
        let entry = requestsById.get(id);
        if (entry && entry.file !== file) {
            // Same API response copied into another file (resume/fork): already counted.
            model.duplicateLines++;
            return;
        }
        if (!entry) {
            const u = msg.usage;
            const req = {
                key: id,
                messageId: id,
                requestId: typeof o.requestId === 'string' ? o.requestId : undefined,
                timestamp: ts,
                model: typeof msg.model === 'string' ? msg.model : 'unknown',
                usage: parseUsage(u),
                thread: thread.id,
                serviceTier: u?.service_tier ?? undefined,
                speed: u?.speed ?? undefined,
                inferenceGeo: u?.inference_geo ?? undefined,
                webSearchRequests: num(u?.server_tool_use?.web_search_requests),
                webFetchRequests: num(u?.server_tool_use?.web_fetch_requests),
                stopReason: msg.stop_reason ?? undefined,
                hadThinking: false,
                thinkingTokens: typeof u?.output_tokens_details?.thinking_tokens === 'number' ? u.output_tokens_details.thinking_tokens : undefined,
            };
            if (!thread.model)
                thread.model = req.model;
            model.requests.push(req);
            thread.timeline.push({ type: 'request', request: req });
            const item = addItem(thread, { category: 'assistant.text', label: 'assistant response', chars: 0, timestamp: ts });
            entry = { req, item, file };
            requestsById.set(id, entry);
        }
        else if (!entry.req.stopReason && msg.stop_reason) {
            entry.req.stopReason = msg.stop_reason;
        }
        const content = Array.isArray(msg.content) ? msg.content : [];
        for (const b of content) {
            if (!b)
                continue;
            if (b.type === 'text' && typeof b.text === 'string')
                entry.item.chars += b.text.length;
            else if (b.type === 'thinking' || b.type === 'redacted_thinking')
                entry.req.hadThinking = true;
            else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
                const name = String(b.name ?? 'unknown');
                const input = (b.input ?? {});
                entry.item.chars += name.length + JSON.stringify(input).length;
                if (typeof b.id === 'string' && !toolUses.has(b.id)) {
                    const cls = classifyTool(name, input, model.cwd);
                    toolUses.set(b.id, { name, cls, thread: thread.id, input });
                    model.toolCalls++;
                    model.toolCallsByName[name] = (model.toolCallsByName[name] ?? 0) + 1;
                    if (name === 'Task' || name === 'Agent')
                        model.subagentCalls++;
                    if (cls.category === 'tool.edit' && cls.filePath)
                        thread.timeline.push({ type: 'edit', timestamp: ts, filePath: cls.filePath });
                }
            }
        }
        entry.item.estTokens = Math.round(entry.item.chars / 3.4);
    };
    const handleUser = (o, thread, ts) => {
        const msg = o.message;
        if (!msg)
            return;
        const content = msg.content;
        if (o.isCompactSummary) {
            const { chars, text } = textOf(content);
            addItem(thread, { category: 'compaction', label: 'compaction summary', chars, estTokens: estimateTokens(text), timestamp: ts });
            return;
        }
        if (typeof content === 'string') {
            const c = classifyUserText(content, !!o.isMeta);
            if (c.isPrompt && !thread.isSubagent) {
                model.userPrompts++;
                thread.timeline.push({ type: 'user-turn', timestamp: ts });
            }
            addItem(thread, { category: c.category, label: c.label, chars: content.length, estTokens: estimateTokens(content), timestamp: ts });
            return;
        }
        if (!Array.isArray(content))
            return;
        let promptCounted = false;
        for (const b of content) {
            if (!b || typeof b !== 'object')
                continue;
            if (b.type === 'tool_result') {
                const tu = toolUses.get(b.tool_use_id);
                const { chars, text, images } = textOf(b.content);
                const est = estimateTokens(text) + images * estimateImageTokens();
                const cls = tu?.cls ?? { category: 'tool.other', label: 'unknown tool', groupKey: 'unknown' };
                const item = addItem(thread, {
                    category: cls.category,
                    label: cls.label,
                    tool: tu?.name ?? 'unknown',
                    toolUseId: b.tool_use_id,
                    chars,
                    estTokens: est,
                    fingerprint: text ? fingerprint(text) : undefined,
                    filePath: cls.filePath,
                    range: cls.range,
                    timestamp: ts,
                    isError: !!b.is_error,
                    meta: { groupKey: cls.groupKey, ...(images ? { images } : {}) },
                });
                // Link subagent threads to the tool call that spawned them.
                if (tu && (tu.name === 'Task' || tu.name === 'Agent')) {
                    const r = o.toolUseResult;
                    const agentId = typeof r?.agentId === 'string' ? r.agentId : undefined;
                    if (agentId)
                        agentLinks.set(agentId, { agentType: String(tu.input.subagent_type ?? r?.agentType ?? 'agent'), description: safeLabel(String(tu.input.description ?? ''), 60) });
                }
                void item;
            }
            else if (b.type === 'text' && typeof b.text === 'string') {
                const c = classifyUserText(b.text, !!o.isMeta);
                if (c.isPrompt && !promptCounted && !thread.isSubagent) {
                    model.userPrompts++;
                    promptCounted = true;
                    thread.timeline.push({ type: 'user-turn', timestamp: ts });
                }
                addItem(thread, { category: c.category, label: c.label, chars: b.text.length, estTokens: estimateTokens(b.text), timestamp: ts });
            }
            else if (b.type === 'image' || b.type === 'document') {
                addItem(thread, { category: 'user', label: b.type, chars: 0, estTokens: estimateImageTokens(), timestamp: ts });
            }
        }
    };
    const handleAttachment = (o, thread, ts) => {
        const att = o.attachment;
        if (!att)
            return;
        const type = String(att.type ?? 'unknown');
        if (type === 'prompt_snapshot') {
            const snap = snapshotOf(att);
            if (snap)
                thread.promptSnapshot = snap;
            return;
        }
        if (o.rendered === undefined || o.rendered === null)
            return; // not sent to the model
        const text = renderedText(o.rendered);
        if (!text)
            return;
        let category = classifyAttachment(type);
        let label = type.replace(/_/g, ' ');
        if (type === 'queued_command' && att.humanTurn) {
            category = 'user';
            label = 'queued user prompt';
            if (!thread.isSubagent) {
                model.userPrompts++;
                thread.timeline.push({ type: 'user-turn', timestamp: ts });
            }
        }
        if (type === 'queued_command' && !att.humanTurn)
            label = 'queued messages (task & agent notifications)';
        if (type === 'instructions')
            label = 'instruction files (CLAUDE.md / memory)';
        addItem(thread, { category, label, chars: text.length, estTokens: estimateTokens(text), fingerprint: fingerprint(text), timestamp: ts, meta: { attachment: type } });
    };
    await processFile(files.main, 'main', false);
    for (const f of files.subagents) {
        const agentId = path.basename(f).replace(/^agent-/, '').replace(/\.jsonl$/, '');
        await processFile(f, `agent:${agentId}`, true);
        const t = threads.get(`agent:${agentId}`);
        if (t) {
            try {
                const meta = JSON.parse(fs.readFileSync(f.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
                t.agentType = typeof meta.agentType === 'string' ? meta.agentType : undefined;
                t.description = typeof meta.description === 'string' ? safeLabel(meta.description, 60) : undefined;
            }
            catch {
                /* meta file is optional */
            }
        }
    }
    for (const [agentId, link] of agentLinks) {
        const t = threads.get(`agent:${agentId}`);
        if (t) {
            t.agentType ??= link.agentType;
            t.description ??= link.description;
        }
    }
    model.versions = [...versions].sort(compareVersions);
    model.threads = [...threads.values()].filter((t) => t.timeline.length > 0);
    model.threads.sort((a, b) => (a.id === 'main' ? -1 : b.id === 'main' ? 1 : 0));
    if (model.startTime === Infinity)
        model.startTime = 0;
    return model;
}
export function compareVersions(a, b) {
    const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d)
            return d;
    }
    return 0;
}
