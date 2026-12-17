import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
/**
 * `/analytics`, `/optimise`, `/optimize` or their `/tokenferret:` namespaced forms, followed by
 * whitespace or the end of the prompt — never other commands such as `/optimize-images`.
 */
export const COMMAND_RE = /^\s*\/(tokenferret:)?(analytics|optimi[sz]e)(?=\s|$)/i;
const toCommand = (name) => (name.toLowerCase().startsWith('optimi') ? 'optimise' : 'analytics');
/** What the prompt text starts with, whoever owns that command name. */
export function parseCommand(prompt) {
    if (typeof prompt !== 'string')
        return undefined;
    const m = COMMAND_RE.exec(prompt);
    if (!m)
        return undefined;
    return { command: toCommand(m[2]), name: m[2].toLowerCase(), namespaced: !!m[1], hasArgs: /\S/.test(prompt.slice(m[0].length)) };
}
/** The command the prompt starts with, ignoring who owns it. */
export function matchCommand(prompt) {
    return parseCommand(prompt)?.command;
}
/** UserPromptExpansion: answer only when Claude Code resolved the prompt to TokenFerret's own command. */
export function expandedCommand(input) {
    if (input.command_source !== 'plugin' || typeof input.command_name !== 'string')
        return undefined;
    const m = /^tokenferret:(analytics|optimi[sz]e)$/i.exec(input.command_name.trim());
    return m ? toCommand(m[1]) : undefined;
}
/**
 * UserPromptSubmit safety net. `/tokenferret:analytics` always counts. A bare `/analytics` counts only
 * when nothing follows it (`/analytics why is my dashboard empty?` is a question for the model) and
 * no project or user command or skill of that name exists, because the bare name is theirs first.
 */
export function submittedCommand(prompt, cwd) {
    const typed = parseCommand(prompt);
    if (!typed)
        return undefined;
    if (typed.namespaced)
        return typed.command;
    if (typed.hasArgs || hasOwnCommand(typed.name, cwd))
        return undefined;
    return typed.command;
}
/** The command a hook input asks TokenFerret to answer, if any. */
export function commandForHook(input) {
    if (input.hook_event_name === 'UserPromptExpansion')
        return expandedCommand(input);
    return submittedCommand(input.prompt, typeof input.cwd === 'string' ? input.cwd : undefined);
}
/**
 * Whether a project or user command or skill called `name` exists: `.claude/commands/<name>.md` or
 * `.claude/skills/<name>/` in the working directory or any folder above it, or in the user's Claude
 * directory (`$CLAUDE_CONFIG_DIR`, else `~/.claude`; the home folder itself is not walked again, so
 * a custom config directory is respected). Erring towards "exists" only means TokenFerret steps aside
 * for the bare name.
 */
export function hasOwnCommand(name, cwd) {
    const roots = [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')];
    if (cwd) {
        const home = path.resolve(os.homedir());
        let dir = path.resolve(cwd);
        for (let depth = 0; depth < 32; depth++) {
            if (dir !== home)
                roots.push(path.join(dir, '.claude'));
            const parent = path.dirname(dir);
            if (parent === dir)
                break;
            dir = parent;
        }
    }
    return roots.some((root) => {
        try {
            return fs.existsSync(path.join(root, 'commands', `${name}.md`)) || fs.existsSync(path.join(root, 'skills', name));
        }
        catch {
            return false;
        }
    });
}
