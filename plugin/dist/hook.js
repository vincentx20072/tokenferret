#!/usr/bin/env node
/**
 * Fast entry point for TokenFerret's Claude Code hooks (UserPromptSubmit and UserPromptExpansion).
 * UserPromptSubmit runs before every prompt, so this only reads stdin and checks the command; the
 * full CLI is loaded only for TokenFerret's own /analytics or /optimise.
 * Any failure exits silently so a prompt is never blocked by a TokenFerret problem.
 */
import { commandForHook } from './command.js';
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
    const command = commandForHook(input);
    if (!command)
        return;
    const { handleHook } = await import('./cli.js');
    const out = await handleHook(input, command);
    if (out)
        process.stdout.write(out);
}
main().catch(() => undefined);
