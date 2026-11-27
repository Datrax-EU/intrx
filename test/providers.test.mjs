// What each provider sends and how it reads the answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeServer } from './fake-server.mjs';
import { createModel, instrument } from '../src/model.js';
import { system, user, assistant, toolResult } from '../src/messages.js';

const tools = [{ name: 'lookup', description: 'find a thing', parameters: { type: 'object', properties: { q: { type: 'string' } } } }];
const call = { id: 'c1', name: 'lookup', args: { q: 'x' }, rawArgs: '{"q": "x"}' };
const convo = [system('sys', { cache: '1h' }), user('hi'), assistant('', [call]), toolResult(call, 'found')];

test('openai-compatible: the request carries only what is set; the answer is read', async () => {
  const srv = await fakeServer(() => ({ json: {
    choices: [{ finish_reason: 'tool_calls', message: { content: null, reasoning_content: 'hmm', tool_calls: [{ id: 't1', function: { name: 'lookup', arguments: '{"q":' } }] } }],
    usage: { prompt_tokens: 10, completion_tokens: 2 },
  } }));
  try {
    const m = createModel({ provider: 'openai', baseUrl: `${srv.url}/v1/`, apiKey: 'k', model: 'm1', temperature: 0.2, maxTokens: 100, extra: () => ({ seed: 7 }) });
    const r = await m.complete(convo, { tools, headers: { 'x-run': 'r1' } });
    const req = srv.requests[0];
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer k');
    assert.equal(req.headers['x-run'], 'r1');
    assert.deepEqual(Object.keys(req.body), ['model', 'temperature', 'tools', 'seed', 'max_tokens', 'messages']);
    assert.deepEqual(req.body.messages[2].tool_calls[0].function, { name: 'lookup', arguments: '{"q": "x"}' }, 'the arguments go back as the model wrote them');
    assert.deepEqual(req.body.messages[3], { role: 'tool', content: 'found', tool_call_id: 'c1' });
    assert.equal(r.text, '');
    assert.equal(r.reasoning, 'hmm');
    assert.equal(r.finish, 'tool_calls');
    assert.equal(r.toolCalls[0].rawArgs, '{"q":');
    assert.ok(r.toolCalls[0].error, 'arguments that are not JSON carry the parser error');
    assert.deepEqual(r.usage, { prompt_tokens: 10, completion_tokens: 2 });
    const noKey = createModel({ provider: 'openai', baseUrl: srv.url, model: 'm1' });
    await noKey.complete([user('x')]);
    assert.equal(srv.requests[1].headers.authorization, undefined, 'no placeholder key');
  } finally { srv.close(); }
});

test('anthropic: system and tools marked for the cache, tool results merged, thinking and betas as given', async () => {
  const srv = await fakeServer(() => ({ json: {
    content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'u1', name: 'lookup', input: { q: 'y' } }],
    stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 1 },
  } }));
  try {
    const m = createModel({ provider: 'anthropic', baseUrl: srv.url, apiKey: 'k', model: 'claude-x', temperature: 1, maxTokens: 50,
      thinking: { type: 'disabled' }, cacheTtl: '1h', betas: ['b1', 'b2'] });
    const r = await m.complete(convo, { tools, headers: { 'x-run': 'r1' } });
    const req = srv.requests[0];
    assert.equal(req.url, '/v1/messages');
    assert.equal(req.headers['x-api-key'], 'k');
    assert.equal(req.headers['anthropic-beta'], 'b1,b2');
    assert.equal(req.headers['x-run'], 'r1');
    assert.deepEqual(Object.keys(req.body), ['model', 'temperature', 'max_tokens', 'tools', 'thinking', 'messages', 'system']);
    assert.deepEqual(req.body.tools[0].cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.deepEqual(req.body.system, [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
    assert.deepEqual(req.body.messages.at(-1), { role: 'user', content: [{ type: 'tool_result', content: 'found', tool_use_id: 'c1' }] });
    assert.equal(r.text, 'ok');
    assert.deepEqual(r.toolCalls, [{ id: 'u1', name: 'lookup', args: { q: 'y' }, rawArgs: '{"q":"y"}' }]);
    assert.equal(r.usage.prompt_tokens, 5);

    const plain = createModel({ provider: 'anthropic', baseUrl: srv.url, apiKey: 'k', model: 'claude-x' });
    await plain.complete([system('s', { cache: true }), user('x')], { tools });
    const b = srv.requests[1];
    assert.equal(b.headers['anthropic-beta'], undefined);
    assert.equal(b.body.thinking, undefined);
    assert.equal(b.body.max_tokens, 4096);
    assert.deepEqual(b.body.tools[0].cache_control, { type: 'ephemeral' });
    assert.deepEqual(b.body.system[0].cache_control, { type: 'ephemeral' });
  } finally { srv.close(); }
});

test('anthropic: an image given as a data URL is sent as base64', async () => {
  const srv = await fakeServer(() => ({ json: { content: [], stop_reason: 'end_turn' } }));
  try {
    const m = createModel({ provider: 'anthropic', baseUrl: srv.url, apiKey: 'k', model: 'claude-x' });
    await m.complete([user([{ type: 'text', text: 'see' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }])]);
    assert.deepEqual(srv.requests[0].body.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  } finally { srv.close(); }
});

test('ollama: native chat API with the context size; usage read from its counters', async () => {
  const srv = await fakeServer(() => ({ json: { message: { content: '', tool_calls: [{ function: { name: 'lookup', arguments: { q: 'z' } } }] }, done_reason: 'stop', prompt_eval_count: 9, eval_count: 3 } }));
  try {
    const m = createModel({ provider: 'ollama', baseUrl: srv.url, model: 'llama', temperature: 0.1, maxTokens: 64, numCtx: 8192, keepAlive: '5m', think: false });
    const r = await m.complete(convo, { tools });
    const req = srv.requests[0];
    assert.equal(req.url, '/api/chat');
    assert.equal(req.body.stream, false);
    assert.deepEqual(req.body.options, { temperature: 0.1, num_predict: 64, num_ctx: 8192 });
    assert.deepEqual(req.body.messages[3], { role: 'tool', content: 'found', tool_name: 'lookup' });
    assert.deepEqual(r.toolCalls[0].args, { q: 'z' });
    assert.deepEqual(r.usage, { prompt_tokens: 9, completion_tokens: 3 });
  } finally { srv.close(); }
});

test('createModel refuses an unknown provider', () => {
  assert.throws(() => createModel({ provider: 'nope' }), /unknown provider nope/);
});

test('instrument: headers per purpose, one report per call, failures and retries included', async () => {
  let n = 0;
  const srv = await fakeServer(() => (++n === 2 ? { status: 503, json: {} } : { json: { choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } } }));
  try {
    const calls = [];
    const m = instrument(createModel({ provider: 'openai', baseUrl: srv.url, model: 'm', http: { retries: [5], logger: { warn() {} } } }), {
      headers: (purpose) => ({ 'x-purpose': purpose }),
      onCall: (c) => calls.push(c),
    });
    await m.complete([user('x')]);
    await m.complete([user('x')], { purpose: 'check' });
    assert.equal(srv.requests[0].headers['x-purpose'], 'agent');
    assert.equal(srv.requests[1].headers['x-purpose'], 'check');
    assert.deepEqual(calls.map(c => [c.purpose, c.finish, c.tool_calls, c.prompt_tokens, c.retries]), [['agent', 'stop', 0, 3, undefined], ['check', 'stop', 0, 3, 1]]);
    const failing = instrument(createModel({ provider: 'openai', baseUrl: 'http://127.0.0.1:9', model: 'm', http: { retries: [] } }), { onCall: (c) => calls.push(c) });
    await assert.rejects(failing.complete([user('x')]));
    assert.ok(calls.at(-1).error);
  } finally { srv.close(); }
});
