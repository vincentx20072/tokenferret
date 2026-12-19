#!/usr/bin/env node
// Opens a local Token Ferret dashboard link in the default browser, for the Claude Code mod (which has
// no way to start programs other than node). Only http://127.0.0.1 links are opened.
//   node prototypes/option1-plugin/open-url.mjs http://127.0.0.1:PORT/?t=TOKEN
import { openBrowser } from '../option3-dashboard/server.mjs';

const url = process.argv[2] ?? '';
if (!/^http:\/\/127\.0\.0\.1:\d+\/(\?t=[\w-]+)?$/.test(url)) {
  console.error('Only a local dashboard link (http://127.0.0.1:PORT/...) can be opened.');
  process.exit(2);
}
openBrowser(url);
