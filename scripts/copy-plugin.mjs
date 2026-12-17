// Copies the compiled CLI into the plugin so the installed plugin is self-contained.
// TokenFerret has no runtime dependencies, so dist/ is all the plugin needs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'dist');
const dest = path.join(root, 'plugin', 'dist');
fs.rmSync(dest, { recursive: true, force: true });
// Runtime JavaScript only: type declarations are for library users of the npm package.
fs.cpSync(src, dest, { recursive: true, filter: (p) => !p.endsWith('.d.ts') });
fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ type: 'module' }) + '\n');
// stderr, so tools that read npm's stdout (npm pack --json) are not disturbed.
console.error(`Copied ${src} -> ${dest}`);
