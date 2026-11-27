// The splitter must cut text exactly as LangChain's RecursiveCharacterTextSplitter
// does, metadata included. test/fixtures/splitter.json holds LangChain's chunks
// of the texts in fixtures/splitter-texts.mjs (scripts/gen-splitter-fixtures.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createDocuments, splitText } from '../src/splitter.js';
import { TEXTS } from './fixtures/splitter-texts.mjs';

const { cases } = JSON.parse(readFileSync(new URL('./fixtures/splitter.json', import.meta.url), 'utf8'));

test('same chunks and line numbers as LangChain on every fixture text', () => {
  assert.equal(cases.length, 27);
  for (const c of cases) {
    const mine = createDocuments(TEXTS[c.label], { source: c.label }, { ...c.opts, warn: () => {} });
    assert.deepEqual(mine, c.expected, `${c.label} @ ${c.opts.chunkSize}/${c.opts.chunkOverlap}`);
  }
});

test('metadata.loc is kept and extended; an overlap as large as the chunk is refused', () => {
  const [d] = createDocuments('a\nb', { loc: { page: 2 } });
  assert.deepEqual(d.metadata, { loc: { page: 2, lines: { from: 1, to: 2 } } });
  assert.throws(() => splitText('x', { chunkSize: 10, chunkOverlap: 10 }), /chunkOverlap >= chunkSize/);
});
