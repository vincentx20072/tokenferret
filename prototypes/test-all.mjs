#!/usr/bin/env node
// Runs every prototype test. They are named so the main suite (vitest, `npm run check`) skips them.
//   node prototypes/test-all.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', cwd: here, ...opts }).status ?? 1;
let failed = 0;

// Every *.node-test.mjs under prototypes/ (the main suite's vitest pattern never matches that name).
// The desktop companion stays off while tests run, so no ferret walks across the screen.
const nodeTests = readdirSync(here, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.node-test.mjs') && !f.includes('node_modules'))
  .sort();
failed += run(process.execPath, ['--test', ...nodeTests], { env: { ...process.env, TOKENFERRET_COMPANION: 'off' } }) ? 1 : 0;

// The mod's test has to sit in the mod as *.test.tsx while `claude plugin test` runs, and nowhere
// vitest can see it otherwise: copy it in, run, take it out.
const mod = path.join(here, 'option1-plugin', 'ferret-lab');
const target = path.join(mod, 'hooks', 'ferret.test.tsx');
copyFileSync(path.join(here, 'option1-plugin', 'mod.test-source.tsx'), target);
try {
  let status = run('claude', ['plugin', 'test', mod]);
  if (status === 1 && process.platform === 'win32') status = run('claude', ['plugin', 'test', `"${mod}"`], { shell: true }); // npm's claude.cmd
  failed += status ? 1 : 0;
} finally {
  rmSync(target, { force: true });
}
console.log(failed ? `\n${failed} test group(s) failed` : '\nAll prototype tests passed');
process.exit(failed ? 1 : 0);
