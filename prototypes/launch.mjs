#!/usr/bin/env node
// Token Ferret prototype launcher: try the four interface options side by side.
//
//   node prototypes/launch.mjs          a menu
//   node prototypes/launch.mjs <key>    run one entry straight away (for example: 1a, 3a, 4a)
//
// Entries marked "demo data" use made-up numbers; every other entry reads your real Claude Code
// sessions on this computer. Nothing here calls a model or sends anything off this computer.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const node = process.execPath;
const p = (...parts) => path.join(HERE, ...parts);

// Settings for trying the Option 1 status line in a Claude Code session started from here.
function statusSettings() {
  const file = path.join(os.tmpdir(), 'token-ferret-lab-settings.json');
  const command = `"${node}" "${p('option1-plugin', 'statusline.mjs')}"`;
  writeFileSync(file, JSON.stringify({ statusLine: { type: 'command', command, padding: 0 } }, null, 2));
  return file;
}

const ENTRIES = [
  { group: 'Option 1: inside Claude Code (plugin, status line)' },
  { key: '1a', label: 'Report with the ferret popup (demo data)', argv: [p('option1-plugin', 'report.mjs'), '--simulate'] },
  { key: '1b', label: 'Report with the ferret popup (your latest session)', argv: [p('option1-plugin', 'report.mjs')] },
  { key: '1c', label: 'Status line preview: usage | pace | spend (demo data)', argv: [p('option1-plugin', 'statusline.mjs'), '--demo'] },
  {
    key: '1d',
    label: 'Start Claude Code with the ferret mod and status line (then type /analytics, /optimise or /dashboard)',
    run: () => {
      const settings = statusSettings();
      const args = ['--plugin-dir', p('option1-plugin', 'ferret-lab'), '--settings', settings];
      console.log(`\nclaude ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}\n`);
      console.log('In that session type:  /analytics   /optimise   /dashboard   (add "last 10" to pool your last 10 sessions, or "demo" for made-up data)');
      console.log('Quit that session (/exit) to come back here.\n');
      let r = spawnSync('claude', args, { stdio: 'inherit' });
      if (r.error?.code === 'ENOENT' && process.platform === 'win32') {
        // An npm-installed claude is a .cmd script, which only a shell can start: quote every argument.
        r = spawnSync('claude', args.map((a) => `"${a}"`), { stdio: 'inherit', shell: true });
      }
      if (r.error) console.error(`Could not start Claude Code: ${r.error.message}`);
      return r.status ?? 1;
    },
  },
  { key: '1e', label: 'Report, your last 10 sessions pooled together', argv: [p('option1-plugin', 'report.mjs'), '--last', '10'] },
  { key: '1f', label: '/optimise: every fix in full, every wasted item, cost, cache, context and agents (your latest session)', argv: [p('option1-plugin', 'report.mjs'), '--optimise'] },
  { key: '1g', label: 'Turn the Token Ferret status line on in Claude Code, for plan usage (asks first, keeps a backup)', argv: [p('option1-plugin', 'install-statusline.mjs')] },
  { key: '1h', label: 'Undo 1g: put your previous status line back', argv: [p('option1-plugin', 'install-statusline.mjs'), '--undo'] },
  { group: 'Option 3: local dashboard in your browser (Ctrl+C stops it)' },
  { key: '3a', label: 'Dashboard (demo data)', argv: [p('option3-dashboard', 'server.mjs'), '--simulate', '--open'] },
  { key: '3b', label: 'Dashboard (your sessions)', argv: [p('option3-dashboard', 'server.mjs'), '--open'] },
  { key: '3c', label: 'The ferret comes in with "Click here" and opens the dashboard (demo data)', argv: [p('option4-companion', 'popup.mjs'), '--dashboard', '--simulate'] },
  { group: 'Option 4: desktop companion (Windows prototype)' },
  { key: '4a', label: 'Ferret walks on, searches, finds the token, shows the summary card (demo data)', argv: [p('option4-companion', 'demo.mjs'), '--simulate', '--stats'] },
  { key: '4b', label: 'Confused ferret: a failed report', argv: [p('option4-companion', 'demo.mjs'), '--error'] },
  { key: '4c', label: 'With your latest session', argv: [p('option4-companion', 'demo.mjs')] },
  { key: '4d', label: 'Reduced motion (fades, still poses)', argv: [p('option4-companion', 'demo.mjs'), '--simulate', '--reduced-motion'] },
  { key: '4e', label: 'Two reports back to back (one window, no duplicates)', argv: [p('option4-companion', 'demo.mjs'), '--twice'] },
];

function run(entry) {
  console.log(`\n▶ ${entry.label}\n`);
  if (entry.run) return entry.run();
  const r = spawnSync(node, entry.argv, { stdio: 'inherit', cwd: ROOT });
  if (r.error) console.error(r.error.message);
  return r.status ?? 1;
}

function menu() {
  console.log('\n\x1b[38;2;232;170;40m⦿\x1b[0m Token Ferret prototypes · No token left unturned.\n');
  for (const e of ENTRIES) console.log(e.group ? `\n  ${e.group}` : `    ${e.key.padEnd(4)}${e.label}`);
  console.log('\n    q   quit\n');
}

if (!existsSync(path.join(ROOT, 'dist', 'index.js'))) {
  console.log('TokenFerret is not built yet. Run this first:  npm run build');
  process.exit(1);
}

const direct = process.argv[2];
if (direct) {
  const entry = ENTRIES.find((e) => e.key === direct);
  if (!entry) {
    menu();
    process.exit(2);
  }
  process.exit(run(entry) ?? 0);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
for (;;) {
  menu();
  const answer = (await rl.question('Pick one: ')).trim().toLowerCase();
  if (answer === 'q' || answer === '') break;
  const entry = ENTRIES.find((e) => e.key === answer);
  if (!entry) continue;
  rl.pause();
  run(entry);
  rl.resume();
  await rl.question('\nPress Enter for the menu… ');
}
rl.close();
