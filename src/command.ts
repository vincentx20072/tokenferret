/**
 * The two slash commands TokenFerret answers. Shared by the fast hook entry (src/hook.ts) and the CLI,
 * and deliberately import-free so the hook stays cheap on every prompt.
 *
 * Matches `/analytics`, `/optimise`, `/optimize` and the `/tokenferret:` namespaced forms, followed by
 * whitespace or the end of the prompt — never other commands such as `/optimize-images`.
 */
export const COMMAND_RE = /^\s*\/(?:tokenferret:)?(analytics|optimi[sz]e)(?=\s|$)/i;

export type Command = 'analytics' | 'optimise';

export function matchCommand(prompt: unknown): Command | undefined {
  if (typeof prompt !== 'string') return undefined;
  const m = COMMAND_RE.exec(prompt);
  if (!m) return undefined;
  return m[1].toLowerCase().startsWith('optimi') ? 'optimise' : 'analytics';
}
