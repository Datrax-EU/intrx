// postJson against a local server that misbehaves on purpose: a model answer
// whose connection dies halfway, or whose 200 body is not JSON, is a failed
// attempt and is tried again; it is never read as an empty answer.
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import http from 'node:http';
import { postJson, HttpError } from '../src/http.js';

const answers = [];
let hits = 0;
let lastHeaders;
const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    hits++;
    lastHeaders = req.headers;
    const a = answers.shift() || { body: '{"ok":true}' };
    if (a.hang) return;
    res.writeHead(a.status || 200, { 'content-type': a.type || 'application/json' });
    if (a.drop) { res.write('{"choices":[{"message":{"content":"Half an ans'); return setTimeout(() => res.destroy(), 10); }
    res.end(a.body);
  });
});
let base;
before(async () => { await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.closeAllConnections(); server.close(); });

// One quick retry keeps the tests short; the policy is the same.
const lines = [];
const opts = { retries: [10], logger: { warn: (l) => lines.push(l) }, label: 'model test' };

test('a connection that dies halfway through the answer is retried', async () => {
  hits = 0; lines.length = 0;
  answers.push({ drop: true }, { body: '{"answer":"whole"}' });
  assert.deepEqual(await postJson(`${base}/m`, {}, opts), { answer: 'whole' });
  assert.equal(hits, 2);
  assert.match(lines[0], /^\[intrx\] model test: .* retry 1 of 1 in 10 ms/);
});

test('a 200 whose body is not JSON is retried, never returned as an empty answer', async () => {
  hits = 0; lines.length = 0;
  answers.push({ body: '<html>502 Bad Gateway</html>', type: 'text/html' }, { body: '{"answer":"real"}' });
  assert.deepEqual(await postJson(`${base}/m`, {}, opts), { answer: 'real' });
  assert.equal(hits, 2);
  assert.match(lines[0], /HTTP 200 with a body that is not JSON/);
});

test('a 200 that is never JSON ends as an error that says so', async () => {
  answers.push({ body: '{"choices":[{"mess' }, { body: '{"choices":[{"mess' });
  await assert.rejects(postJson(`${base}/m`, {}, opts), (e) => e instanceof HttpError && e.status === 200 && /not JSON/.test(e.message));
});

test('an error status keeps its message; a 4xx is not retried, a 503 is', async () => {
  hits = 0;
  answers.push({ status: 400, body: '{"error":{"message":"bad request"}}' });
  await assert.rejects(postJson(`${base}/m`, {}, opts), (e) => e instanceof HttpError && e.message === '400 bad request' && e.status === 400);
  assert.equal(hits, 1);
  hits = 0;
  answers.push({ status: 503, body: '{"error":"busy"}' }, { body: '{"ok":1}' });
  assert.deepEqual(await postJson(`${base}/m`, {}, opts), { ok: 1 });
  assert.equal(hits, 2);
});

test('retries: [] turns retries off; onRetry is told about each retry', async () => {
  hits = 0;
  answers.push({ status: 503, body: '{}' });
  await assert.rejects(postJson(`${base}/m`, {}, { ...opts, retries: [] }), { status: 503 });
  assert.equal(hits, 1);
  let told = 0;
  answers.push({ status: 502, body: '{}' }, { body: '{}' });
  await postJson(`${base}/m`, {}, { ...opts, onRetry: () => told++ });
  assert.equal(told, 1);
});

test('an abort cancels the request in flight and is not retried', async () => {
  hits = 0;
  answers.push({ hang: true });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  const started = Date.now();
  await assert.rejects(postJson(`${base}/m`, {}, { ...opts, signal: ac.signal }), { name: 'AbortError' });
  assert.ok(Date.now() - started < 1000);
  assert.equal(hits, 1);
});

test('headers and user agent: the caller\'s headers are sent, the user agent can be set', async () => {
  await postJson(`${base}/m`, {}, { ...opts, headers: { 'x-trace': 't1' }, userAgent: 'my-app/1' });
  assert.equal(lastHeaders['x-trace'], 't1');
  assert.equal(lastHeaders['user-agent'], 'my-app/1');
  await postJson(`${base}/m`, {}, opts);
  assert.match(lastHeaders['user-agent'], /^intrx\//);
});
