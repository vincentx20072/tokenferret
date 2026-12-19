#!/usr/bin/env node
// The ferret popup on its own, for callers that aren't a report:
//
//   node prototypes/option4-companion/popup.mjs --dashboard <url>     the ferret comes in with a
//        "Click here" card; a click opens <url> (http on 127.0.0.1 or localhost only) in the browser.
//        Stays up to two minutes, or until clicked.
//   node prototypes/option4-companion/popup.mjs --dashboard --simulate   the same, with a demo link
//        to a local dashboard started for the purpose (demo data), for trying it from the launcher.
//
// Windows only for now; elsewhere it prints the link and exits. Exits as soon as the ferret has the
// request: the popup is its own process and leaves by itself.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Companion, companionEnabled } from './companion.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

/** Start the demo dashboard and resolve with its link (it prints "… http://127.0.0.1:<port>/?t=…"). */
function startDemoDashboard() {
  return new Promise((resolve, reject) => {
    const server = spawn(process.execPath, [path.join(here, '..', 'option3-dashboard', 'server.mjs'), '--simulate'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let seen = '';
    const timer = setTimeout(() => reject(new Error('The dashboard did not start within 15 s.')), 15000);
    server.stdout.on('data', (d) => {
      seen += d;
      const url = /(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(seen)?.[1];
      if (url) {
        clearTimeout(timer);
        resolve({ url, server });
      }
    });
    server.on('exit', (code) => reject(new Error(`The dashboard stopped (exit ${code}).`)));
  });
}

async function main() {
  if (!argv.includes('--dashboard')) {
    console.error('Usage: popup.mjs --dashboard <url> | --dashboard --simulate');
    process.exitCode = 2;
    return;
  }
  let server = null;
  let url = argv[argv.indexOf('--dashboard') + 1];
  if (argv.includes('--simulate')) ({ url, server } = await startDemoDashboard());
  if (!url || !LOCAL.test(url)) {
    console.error('The dashboard link must be http on 127.0.0.1 or localhost.');
    process.exitCode = 2;
    return;
  }
  console.log(`Dashboard: ${url}`);
  if (!companionEnabled()) return;
  const ferret = await Companion.start();
  ferret.success({
    title: 'Your Token Ferret dashboard is ready',
    lines: ['Usage, waste and fixes for your sessions'],
    link: url,
    action: 'Click here →',
    hold: 120000,
  });
  if (server) {
    console.log('Click the ferret to open it. Ctrl+C stops the demo dashboard.');
    await new Promise((resolve) => server.on('exit', resolve));
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
