// Writes test/fixtures/splitter.json: the chunks LangChain's
// RecursiveCharacterTextSplitter makes of a set of texts, for
// test/splitter.test.mjs. Needs @langchain/textsplitters 0.1, which IntrX does
// not depend on: run it where that package is installed, with LC_SPLITTERS set
// to its entry file, e.g.
//   LC_SPLITTERS=/path/node_modules/@langchain/textsplitters/index.js node scripts/gen-splitter-fixtures.mjs
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { RecursiveCharacterTextSplitter } = await import(process.env.LC_SPLITTERS || '@langchain/textsplitters');

const { TEXTS, OPTS } = await import('../test/fixtures/splitter-texts.mjs');

const cases = [];
for (const [label, text] of Object.entries(TEXTS)) {
  for (const o of OPTS) {
    const docs = await new RecursiveCharacterTextSplitter(o).createDocuments([text], [{ source: label }]);
    cases.push({ label, opts: o, expected: docs.map(d => ({ pageContent: d.pageContent, metadata: d.metadata })) });
  }
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/splitter.json');
writeFileSync(out, JSON.stringify({ generator: '@langchain/textsplitters 0.1 RecursiveCharacterTextSplitter', cases }) + '\n');
console.log(`${cases.length} cases written to ${out}`);
