#!/usr/bin/env node
/**
 * Fast entry point for the Claude Code UserPromptSubmit hook. It runs before every prompt, so it
 * only reads stdin and tests one regex; the full CLI is loaded only for /analytics or /optimise.
 * Any failure exits silently so a prompt is never blocked by a TokenFerret problem.
 */
import { matchCommand } from './command.js';
async function main() {
    const chunks = [];
    for await (const ch of process.stdin)
        chunks.push(ch);
    let input;
    try {
        input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    }
    catch {
        return;
    }
    if (!matchCommand(input.prompt))
        return;
    const { handleHook } = await import('./cli.js');
    const out = await handleHook(input);
    if (out)
        process.stdout.write(out);
}
main().catch(() => undefined);
