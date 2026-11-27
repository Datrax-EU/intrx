// Embeddings, the Qdrant store and the ingest store against a fake server that
// plays both Ollama and Qdrant.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeServer } from './fake-server.mjs';
import { ollamaEmbedder, qdrantStore, scrollAll, searcher, ensureCollection, createIngestStore } from '../src/rag.js';

function backend() {
  let exists = false;
  const pages = [[{ id: 1, payload: { content: 'a' } }], [{ id: 2, payload: { content: 'b' } }]];
  return fakeServer((r) => {
    if (r.url === '/api/embed') return { json: { embeddings: r.body.input.map((t) => [t.length, 1, 0]) } };
    if (r.method === 'GET' && r.url === '/collections/docs') return exists ? { json: { result: {} } } : { status: 404, json: { status: { error: 'Not found' } } };
    if (r.method === 'PUT' && r.url === '/collections/docs') { exists = true; return { json: { result: true } }; }
    if (r.url === '/collections/docs/points/query') return { json: { result: { points: [{ id: 1, score: 0.9, payload: { content: 'chunk one' } }] } } };
    if (r.url === '/collections/docs/points/scroll') {
      const i = r.body.offset ?? 0;
      return { json: { result: { points: pages[i], next_page_offset: i + 1 < pages.length ? i + 1 : null } } };
    }
    return { json: { result: { status: 'ok' } } };
  });
}

test('ensureCollection creates a missing collection sized by one embedding, once', async () => {
  const srv = await backend();
  try {
    const store = qdrantStore({ url: srv.url, collection: 'docs', apiKey: 'qk' });
    const embedder = ollamaEmbedder({ url: srv.url, model: 'emb' });
    assert.equal(await ensureCollection({ store, embedder }), true);
    assert.equal(await ensureCollection({ store, embedder }), false);
    const put = srv.requests.find((r) => r.method === 'PUT');
    assert.deepEqual(put.body, { vectors: { size: 3, distance: 'Cosine' } });
    assert.equal(put.headers['api-key'], 'qk');
    const embed = srv.requests.find((r) => r.url === '/api/embed');
    assert.deepEqual(embed.body, { model: 'emb', input: ['test'], truncate: false });
  } finally { srv.close(); }
});

test('searcher returns the chunk texts; scrollAll follows the pages', async () => {
  const srv = await backend();
  try {
    const store = qdrantStore({ url: () => srv.url, collection: () => 'docs' });
    const search = searcher({ store, embedder: ollamaEmbedder({ url: srv.url, model: 'emb' }), k: 2, filter: { must: [{ key: 'k', match: { value: 'v' } }] } });
    assert.deepEqual(await search('hello'), ['chunk one']);
    const q = srv.requests.find((r) => r.url.endsWith('/points/query'));
    assert.deepEqual(q.body, { query: [5, 1, 0], limit: 2, filter: { must: [{ key: 'k', match: { value: 'v' } }] }, with_payload: ['metadata', 'content'], with_vector: false });
    assert.deepEqual((await scrollAll(store)).map((p) => p.id), [1, 2]);
  } finally { srv.close(); }
});

test('ingest: split, embed, create the collection when missing, upsert { content, metadata }', async () => {
  const srv = await backend();
  try {
    const ing = createIngestStore({ store: qdrantStore({ url: srv.url, collection: 'docs' }), embedder: ollamaEmbedder({ url: srv.url, model: 'emb' }), chunkSize: 40, chunkOverlap: 0 });
    const docs = await ing.split('First paragraph here.\n\nSecond paragraph, a bit longer.', { source: 'a.md' });
    assert.equal(docs.length, 2);
    await ing.add(docs);
    const up = srv.requests.find((r) => r.url === '/collections/docs/points?wait=true');
    assert.equal(up.body.points.length, 2);
    assert.deepEqual(up.body.points[0].payload, { content: 'First paragraph here.', metadata: { source: 'a.md', loc: { lines: { from: 1, to: 1 } } } });
    assert.match(up.body.points[0].id, /^[0-9a-f-]{36}$/);
    assert.ok(srv.requests.some((r) => r.method === 'PUT' && r.url === '/collections/docs'), 'created before the first write');
  } finally { srv.close(); }
});

test('a store without url or collection says so', async () => {
  await assert.rejects(qdrantStore({ collection: 'x' }).exists(), /url is required/);
  await assert.rejects(ollamaEmbedder({ url: 'http://x' }).embedQuery('q'), /model is required/);
});
