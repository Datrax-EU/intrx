// Reads `npm pack --dry-run --json` on stdin and fails when the package would
// hold anything besides src/ and the top-level documents.
import { readFileSync } from 'node:fs';

const files = JSON.parse(readFileSync(0, 'utf8'))[0].files.map(f => f.path);
const extra = files.filter(f => !/^(src\/.*\.js|README\.md|LICENSE|NOTICE|CHANGELOG\.md|package\.json)$/.test(f));
console.log(`npm pack: ${files.length} files`);
if (extra.length) {
  console.error('unexpected files in the package:', extra);
  process.exit(1);
}
