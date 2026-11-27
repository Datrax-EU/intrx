// The package's public entry points, imported by name as a user would.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('the main entry exports the public API', async () => {
  const m = await import(pkg.name);
  for (const name of ['runLoop', 'createAgent', 'createModel', 'instrument', 'openaiClient', 'anthropicClient', 'ollamaClient',
    'createRunRegistry', 'RunStopped', 'isRunStopped', 'renderSchema', 'checkArgs', 'describeIssues', 'system', 'user', 'assistant', 'toolResult',
    'postJson', 'configureHttp', 'HttpError', 'ollamaEmbedder', 'qdrantStore', 'searcher', 'ensureCollection', 'createIngestStore', 'splitText', 'createDocuments', 'DEFAULT_TEXTS', 'VERSION']) {
    assert.ok(m[name] !== undefined, name);
  }
  assert.equal(m.VERSION, pkg.version, 'VERSION in src/http.js matches package.json');
});

test('every subpath export can be imported', async () => {
  for (const key of Object.keys(pkg.exports)) {
    if (key === '.' || key.endsWith('.json')) continue;
    await import(`${pkg.name}${key.slice(1)}`);
  }
});
