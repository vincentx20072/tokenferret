// Claude Code's usage for the usage hub (shared/usage-hub.mjs): one record per API request, with its
// time, model and token counts, read from the transcripts in ~/.claude/projects (or CLAUDE_CONFIG_DIR).
//
// Read-only. Only assistant lines are parsed, and from them only the message id, time, model and usage:
// no prompt, reply or file content is kept. The rules match the production parser
// (src/adapters/claude-code/parser.ts): one request per message id, local "<synthetic>" error messages
// skipped, and usage parsed by the same function.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchingLines } from './lines.mjs';

const { parseUsage } = await import(new URL('../../../dist/adapters/claude-code/parser.js', import.meta.url).href);

export function claudeProjectsDir(env = process.env) {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/** Every transcript (subagents' included) with its mtime and size: [{ file, mtime, size }]. */
export async function claudeFiles({ root = claudeProjectsDir() } = {}) {
  const out = [];
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) await walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const st = await fs.promises.stat(p);
          out.push({ file: p, mtime: st.mtimeMs, size: st.size });
        } catch {
          /* vanished between readdir and stat */
        }
      }
    }
  }
  await walk(root, 0);
  return out;
}

/**
 * The API requests in a transcript, from byte `from` on: { records, end }. Each record is
 * { id, ts, model, input, cacheRead, cacheWrite5m, cacheWrite1h, output, speed?, geo?, web? }.
 * `seen` holds the message ids already counted from this file (when reading on from `end`).
 */
export async function claudeFileRecords(file, { from = 0, seen = new Set() } = {}) {
  const out = [];
  // Only lines with a usage object can be requests; the rest (prompts, tool results) are skipped unread.
  const { lines, end } = await matchingLines(file, ['"usage":{'], from);
  for (const line of lines) {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = o?.message;
    if (o?.type !== 'assistant' || !msg || typeof msg !== 'object') continue;
    if (msg.model === '<synthetic>' || o.isApiErrorMessage) continue;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) continue;
    const id = typeof msg.id === 'string' ? msg.id : `${o.requestId ?? ''}:${o.uuid ?? ts}`;
    if (seen.has(id)) continue; // streaming repeats the same usage on each content block
    seen.add(id);
    const u = msg.usage ?? undefined;
    const r = { id, ts, model: typeof msg.model === 'string' ? msg.model : 'unknown', ...parseUsage(u) };
    if (u?.speed) r.speed = u.speed;
    if (u?.inference_geo) r.geo = u.inference_geo;
    const web = u?.server_tool_use?.web_search_requests;
    if (Number.isInteger(web) && web > 0) r.web = web;
    out.push(r);
  }
  return { records: out, end };
}
