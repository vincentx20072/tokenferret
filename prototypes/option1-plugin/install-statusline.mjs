#!/usr/bin/env node
// Turn the Token Ferret status line on (or off) in Claude Code, so plan usage shows in every report.
//
//   node prototypes/option1-plugin/install-statusline.mjs           asks, then turns it on
//   node prototypes/option1-plugin/install-statusline.mjs --undo    puts your previous status line back
//   [--settings <file>]   another settings file (default ~/.claude/settings.json)   [--yes]  don't ask
//
// Claude Code passes plan limits (5-hour and weekly use) only to status line commands. The Token Ferret
// status line saves each reading to ~/.tokenferret/, which is where the reports read them from.
// Only the "statusLine" setting is changed; everything else in the file is left as it was. The previous
// value is kept in <settings>.tokenferret-backup.json, so --undo can restore it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const settingsFile = argv.includes('--settings') ? path.resolve(argv[argv.indexOf('--settings') + 1]) : path.join(os.homedir(), '.claude', 'settings.json');
const backupFile = settingsFile.replace(/\.json$/i, '') + '.tokenferret-backup.json';
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'statusline.mjs');
const command = `"${process.execPath}" "${script}"`;

function readSettings() {
  if (!fs.existsSync(settingsFile)) return {};
  const text = fs.readFileSync(settingsFile, 'utf8');
  try {
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${settingsFile} isn't valid JSON, so it was left alone. Fix it, then run this again.`);
  }
}

function writeSettings(settings) {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const tmp = `${settingsFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, settingsFile);
}

async function confirm(question) {
  if (has('--yes')) return true;
  if (!process.stdin.isTTY) {
    console.log('Not asked (no terminal to answer in): run it again with --yes to go ahead.');
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return answer === 'y' || answer === 'yes';
}

async function main() {
  const settings = readSettings();
  if (has('--undo')) {
    if (!fs.existsSync(backupFile)) {
      console.log('Nothing to undo: no backup from this tool was found.');
      return;
    }
    const { statusLine } = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    if (statusLine === undefined) delete settings.statusLine;
    else settings.statusLine = statusLine;
    writeSettings(settings);
    fs.rmSync(backupFile);
    console.log(statusLine ? 'Your previous status line is back.' : 'The Token Ferret status line is off (you had none before).');
    console.log('It takes effect in new Claude Code sessions.');
    return;
  }
  if (settings.statusLine?.command === command) {
    console.log('The Token Ferret status line is already on.');
    return;
  }
  console.log(`Settings file: ${settingsFile}`);
  console.log(settings.statusLine ? `Your current status line: ${settings.statusLine.command ?? JSON.stringify(settings.statusLine)}` : 'You have no status line set.');
  console.log('The new one shows: usage | pace | spend, and saves each plan-usage reading for the reports.');
  if (!(await confirm(settings.statusLine ? 'Replace it with the Token Ferret status line? (a backup is kept)' : 'Turn on the Token Ferret status line?'))) {
    console.log('Nothing changed.');
    return;
  }
  if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, `${JSON.stringify({ statusLine: settings.statusLine }, null, 2)}\n`);
  settings.statusLine = { type: 'command', command, padding: 0 };
  writeSettings(settings);
  console.log('Done. It shows in new Claude Code sessions; plan usage appears after your first reply there.');
  console.log(`To undo: node "${fileURLToPath(import.meta.url)}" --undo`);
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
