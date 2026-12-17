import os from 'node:os';
import path from 'node:path';

/** Where tokenferret keeps its own data: `$TOKENFERRET_HOME`, or `~/.tokenferret`. Nothing is written elsewhere. */
export function tokenferretDir(): string {
  return process.env.TOKENFERRET_HOME || path.join(os.homedir(), '.tokenferret');
}

/** Directories and files under tokenferretDir() are private to the user (effective on POSIX only). */
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;
