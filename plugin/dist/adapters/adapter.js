import { listSessions, resolveSession } from './claude-code/locate.js';
import { parseSession } from './claude-code/parser.js';
import { detectEnvironment } from './claude-code/environment.js';
export const claudeCodeAdapter = {
    id: 'claude-code',
    displayName: 'Claude Code',
    listSessions: (opts) => listSessions(opts),
    resolveSession: (opts) => resolveSession(opts),
    parse: (ref) => parseSession(ref),
    detectEnvironment: (cwd) => detectEnvironment(cwd),
};
export const ADAPTERS = [claudeCodeAdapter];
