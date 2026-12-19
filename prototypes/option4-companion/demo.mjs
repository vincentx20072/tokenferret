// Option 4 demo: the desktop companion during a report.
//
//   node prototypes/option4-companion/demo.mjs              real report for this folder's latest session
//   node prototypes/option4-companion/demo.mjs --simulate   simulated data (made-up numbers)
//   ... --error        a simulated failure ("??")
//   ... --instant      the report finishes before the ferret has walked on
//   ... --cancel       the report process ends without a result (the ferret just leaves)
//   ... --twice        two reports back to back: one ferret, no duplicate windows
//   ... --position beside-terminal | --scale 1.5 | --reduced-motion | --hold-ms 3000
//   ... --stats        measure the companion's memory and CPU while it is on screen
import { execFileSync } from 'node:child_process';
import { Companion, companionEnabled } from './companion.mjs';
import { analyse } from '../shared/engine.mjs';
import { buildModel, planUsage, providerUsage } from '../shared/report-model.mjs';
import { companionLine, summaryCard } from '../option1-plugin/report.mjs';

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const value = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!companionEnabled()) {
  console.log(process.platform === 'win32'
    ? 'The companion is turned off (TOKENFERRET_COMPANION=off).'
    : 'The desktop companion prototype runs on Windows only; see prototypes/option4-companion/README.md for macOS and Linux.');
  process.exit(0);
}
if (flag('--reduced-motion')) process.env.TOKENFERRET_REDUCED_MOTION = '1';
const options = {
  position: value('--position', undefined),
  scale: value('--scale', undefined) ? Number(value('--scale')) : undefined,
  holdMs: value('--hold-ms', undefined) ? Number(value('--hold-ms')) : undefined,
  // The companion module reads its environment defaults when imported, so pass this one directly.
  motion: flag('--reduced-motion') ? 'reduced' : undefined,
};
for (const k of Object.keys(options)) if (options[k] === undefined) delete options[k];

function stats() {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Get-Process FerretCompanion -ErrorAction SilentlyContinue | ForEach-Object { '{0:N1} MB working set, {1:N1} MB private, CPU {2:N2} s' -f ($_.WorkingSet64/1MB), ($_.PrivateMemorySize64/1MB), $_.CPU }"],
    { encoding: 'utf8', windowsHide: true }).trim();
    console.log(`  companion: ${out || 'not running'}`);
  } catch {
    console.log('  companion: could not measure');
  }
}

async function report(label, opts) {
  const simulated = opts.simulate || opts.fail;
  console.log(`${label}: the ferret walks on and searches${simulated ? ' (SIMULATED data)' : ''}…`);
  const ferret = await Companion.start(options);
  const t0 = Date.now();
  try {
    const r = await analyse({ cwd: process.cwd(), ...opts });
    // The summary card: spend, the plan limits, what was wasted, the top fix.
    const model = buildModel(r, { ...planUsage(Date.now(), { simulate: r.source === 'simulated' }), providers: await providerUsage({ simulate: r.source === 'simulated' }) });
    const line = `${r.source === 'simulated' ? 'Demo: ' : ''}${companionLine(model)}`;
    ferret.success(summaryCard(model));
    console.log(`  report ready after ${Date.now() - t0} ms: ${line}`);
  } catch (e) {
    ferret.error(e.message);
    console.log(`  error after ${Date.now() - t0} ms: ${e.message}`);
  }
}

if (flag('--cancel')) {
  console.log('Cancel: the ferret walks on, then this process ends without a result.');
  await Companion.start(options);
  await sleep(2500);
  console.log('  exiting now; the ferret notices and leaves on its own.');
  process.exit(0);
}

const simulate = flag('--simulate') || flag('--instant') || flag('--twice');
const base = { simulate, fail: flag('--error'), delayMs: flag('--instant') ? 0 : simulate || flag('--error') ? 3500 : 2500 };
await report('Report', base);
if (flag('--stats')) {
  await sleep(500);
  stats();
}
if (flag('--twice')) {
  await sleep(2500);
  await report('Second report, while the first ferret is still out', { ...base, delayMs: 2000 });
}
if (flag('--stats')) {
  await sleep(2000);
  stats();
}
