import os from 'node:os';
import path from 'node:path';

/** Where tokentr keeps its own data: `$TOKENTR_HOME`, or `~/.tokentr`. Nothing is written elsewhere. */
export function tokentrDir(): string {
  return process.env.TOKENTR_HOME || path.join(os.homedir(), '.tokentr');
}

/** Directories and files under tokentrDir() are private to the user (effective on POSIX only). */
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;
