// Rules the library keeps, checked in CI next to the tests:
//   - every source file parses;
//   - src/ imports only its own files and node: built-ins (no dependencies);
//   - src/ reads no environment variables (configuration comes in as options);
//   - every file named in package.json "exports" exists.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = path.join(d, f);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') || p.endsWith('.mjs') ? [p] : [];
});

const problems = [];
for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'test')), ...walk(path.join(root, 'scripts')), ...walk(path.join(root, 'examples'))]) {
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); } catch (e) { problems.push(`${file}: does not parse\n${e.stderr}`); }
}
for (const file of walk(path.join(root, 'src'))) {
  const src = readFileSync(file, 'utf8');
  const rel = path.relative(root, file);
  for (const m of src.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
    if (!m[1].startsWith('./') && !m[1].startsWith('../') && !m[1].startsWith('node:')) problems.push(`${rel}: imports ${m[1]} (src/ may import only its own files and node: built-ins)`);
  }
  if (/\bprocess\.env\b/.test(src)) problems.push(`${rel}: reads process.env (take an option instead)`);
}
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
for (const [key, target] of Object.entries(pkg.exports)) {
  if (!existsSync(path.join(root, target))) problems.push(`package.json exports ${key} -> ${target}: no such file`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('check: ok');
