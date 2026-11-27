// The agent loop with a scripted model: order of tool calls, the answers for
// bad arguments and unknown tools, tools that appear mid-run, the step limit,
// abort, and pausing with a note.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLoop, DEFAULT_TEXTS } from '../src/loop.js';
import { createAgent } from '../src/agent.js';
import { system, user } from '../src/messages.js';

const call = (name, args, extra = {}) => ({ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args, rawArgs: JSON.stringify(args), ...extra });

function scripted(replies) {
  const seen = [];
  return {
    seen,
    async complete(messages, { tools, signal }) {
      seen.push({ messages: structuredClone(messages), tools: tools.map(t => t.name), schemas: tools.map(t => t.parameters) });
      const r = replies.shift();
      if (!r) throw new Error('script exhausted');
      if (r.hang) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError'))));
      return { text: r.text ?? '', toolCalls: r.calls ?? [] };
    },
  };
}

const tool = (name, run, schema = { type: 'object', properties: { x: { type: 'string' } } }, extra = {}) =>
  ({ name, description: name, inputSchema: schema, run, ...extra });

const base = [system('sys'), user('do it')];

test('answers with the model\'s text; runs tools and hands their results back', async () => {
  const model = scripted([{ calls: [call('a', { x: '1' })] }, { text: 'done' }]);
  const a = tool('a', async ({ x }) => `a got ${x}`);
  const r = await runLoop({ model, messages: base, tools: [a] });
  assert.equal(r.output, 'done');
  assert.equal(r.stopped, undefined);
  assert.deepEqual({ ...r.steps[0], callId: undefined }, { tool: 'a', args: { x: '1' }, callId: undefined, status: 'ok', observation: 'a got 1' });
  const last = model.seen[1].messages.slice(-2);
  assert.equal(last[0].role, 'assistant');
  assert.deepEqual(last[1], { role: 'tool', toolCallId: last[0].toolCalls[0].id, name: 'a', content: 'a got 1' });
});

test('calls of one reply run one after another, in order; parallel: true runs them at once', async () => {
  for (const parallel of [false, true]) {
    const log = [];
    const slow = tool('slow', async () => { log.push('slow start'); await new Promise(r => setTimeout(r, 30)); log.push('slow end'); return 's'; });
    const fast = tool('fast', async () => { log.push('fast'); return 'f'; });
    const model = scripted([{ calls: [call('slow', {}), call('fast', {})] }, { text: 'ok' }]);
    const r = await runLoop({ model, messages: base, tools: [slow, fast], parallel });
    assert.deepEqual(log, parallel ? ['slow start', 'fast', 'slow end'] : ['slow start', 'slow end', 'fast']);
    assert.deepEqual(r.steps.map(s => s.tool), ['slow', 'fast']);
  }
});

test('arguments that are not JSON, an unknown tool and a bad argument come back as tool results', async () => {
  let ran = 0;
  const a = tool('a', async () => { ran++; return 'ran'; });
  const model = scripted([
    { calls: [{ id: 'bad', name: 'a', args: {}, rawArgs: '{"x": "1', error: 'Unterminated string in JSON at position 8' }] },
    { calls: [call('nope', {})] },
    { calls: [call('a', { x: 5 })] },
    { text: 'gave up' },
  ]);
  const seen = [];
  const r = await runLoop({ model, messages: base, tools: [a], onToolResult: (x) => seen.push([x.step, x.call.name, x.status]) });
  assert.equal(ran, 0);
  assert.deepEqual(r.steps.map(s => s.status), ['invalid-args', 'unknown-tool', 'invalid-args']);
  assert.match(r.steps[0].observation, /^Error: the arguments for a were not valid JSON \(Unterminated string/);
  assert.equal(r.steps[0].args, '{"x": "1', 'the raw arguments are kept');
  assert.equal(r.steps[1].observation, 'Error: there is no tool called nope. Nothing was run. Use one of your tools.');
  assert.equal(r.steps[2].observation, 'Error: invalid arguments for a: x: Expected string, received number. Nothing was run.');
  assert.deepEqual(seen, [[0, 'a', 'invalid-args'], [1, 'nope', 'unknown-tool'], [2, 'a', 'invalid-args']]);
  // The model sees its own broken call, with the arguments it wrote.
  assert.equal(model.seen[1].messages.at(-2).toolCalls[0].rawArgs, '{"x": "1');
});

test('a tool\'s own invalidArgs text wins over the default', async () => {
  const a = tool('a', async () => 'ran', undefined, { invalidArgs: (issues) => `Error: invalid arguments for a — ${issues.map(i => i.message).join('; ')}` });
  const model = scripted([{ calls: [call('a', { x: 5 })] }, { text: 'ok' }]);
  const r = await runLoop({ model, messages: base, tools: [a] });
  assert.equal(r.steps[0].observation, 'Error: invalid arguments for a — Expected string, received number');
});

test('the unknown-tool answer points to the search tool only while it is offered', async () => {
  const find = tool('find_tools', async () => 'found');
  const model = scripted([{ calls: [call('nope', {})] }, { text: 'ok' }]);
  const r = await runLoop({ model, messages: base, tools: [find], searchTool: 'find_tools' });
  assert.equal(r.steps[0].observation, 'Error: there is no tool called nope. Nothing was run. Use one of your tools, or find_tools to search for one.');
  const model2 = scripted([{ calls: [call('nope', {})] }, { text: 'ok' }]);
  const r2 = await runLoop({ model: model2, messages: base, tools: [find], offered: () => [], searchTool: 'find_tools' });
  assert.match(r2.steps[0].observation, /Use one of your tools\.$/);
});

test('a tool added during the run is offered from the next step; a known tool runs before it is offered', async () => {
  const active = new Set(['a']);
  const a = tool('a', async () => { active.add('b'); return 'added b'; });
  const b = tool('b', async () => 'b ran');
  const all = [a, b];
  const model = scripted([{ calls: [call('a', {})] }, { calls: [call('b', {})] }, { text: 'ok' }]);
  const r = await runLoop({ model, messages: base, tools: new Map(all.map(t => [t.name, t])), offered: () => all.filter(t => active.has(t.name)) });
  assert.deepEqual(model.seen.map(s => s.tools), [['a'], ['a', 'b'], ['a', 'b']]);
  assert.equal(r.steps[1].observation, 'b ran');
});

test('schema modes: full by default, simplified on request', async () => {
  const schema = { type: 'object', properties: { kind: { type: 'string', enum: ['a', 'b'] }, n: { type: 'integer', minimum: 1 } }, required: ['kind'] };
  const t = tool('t', async () => 'x', schema);
  const m1 = scripted([{ text: 'ok' }]);
  await runLoop({ model: m1, messages: base, tools: [t] });
  assert.deepEqual(m1.seen[0].schemas[0], schema);
  const m2 = scripted([{ calls: [call('t', { kind: 'zzz', n: 1.5 })] }, { text: 'ok' }]);
  const r = await runLoop({ model: m2, messages: base, tools: [t], schemaMode: 'simplified' });
  assert.deepEqual(m2.seen[0].schemas[0].properties.kind, { type: 'string' });
  assert.equal(r.steps[0].status, 'ok', 'simplified accepts what its schema allows');
});

test('the step limit ends the run with stopped: max-steps and the configured text', async () => {
  const a = tool('a', async () => 'again');
  const model = scripted(Array.from({ length: 3 }, () => ({ calls: [call('a', {})] })));
  const r = await runLoop({ model, messages: base, tools: [a], maxSteps: 3, texts: { stepLimit: 'Agent stopped due to max iterations.' } });
  assert.equal(r.output, 'Agent stopped due to max iterations.');
  assert.equal(r.stopped, 'max-steps');
  assert.equal(model.seen.length, 3);
  const r2 = await runLoop({ model: scripted([{ calls: [call('a', {})] }]), messages: base, tools: [a], maxSteps: 1 });
  assert.equal(r2.output, DEFAULT_TEXTS.stepLimit);
});

test('an abort ends the run at once, and nothing new starts after it', async () => {
  const ac = new AbortController();
  const model = scripted([{ hang: true }, { text: 'must never be asked for' }]);
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(runLoop({ model, messages: base, tools: [], signal: ac.signal }), { name: 'AbortError' });
  assert.equal(model.seen.length, 1);
});

test('resumed with a note at the first of two calls: neither runs, the note reaches the next step', async () => {
  let ran = 0;
  const a = tool('a', async () => { ran++; return 'ran'; });
  const model = scripted([{ calls: [call('a', { x: '1' }), call('a', { x: '2' })] }, { text: 'rethought' }]);
  const pending = [{ by: 'op', text: 'use 3' }];
  let holds = 0;
  const points = [];
  const r = await runLoop({
    model, messages: base, tools: [a],
    hold: async (p) => { points.push(p.kind); return p.kind === 'tool' && ++holds === 1 ? { resumed: true, note: 'use 3' } : { resumed: false }; },
    notes: () => (holds ? pending.splice(0) : []),
  });
  assert.equal(ran, 0);
  assert.deepEqual(points, ['model', 'tool', 'model'], 'no hold for the second call once the first was held');
  assert.deepEqual(r.steps.map(s => [s.status, s.observation]), [['held', DEFAULT_TEXTS.heldNotRun], ['held', DEFAULT_TEXTS.heldNotRun]]);
  assert.equal(model.seen[1].messages.at(-1).content, '[Note from op while the run was paused: use 3]');
  assert.equal(r.output, 'rethought');
});

test('texts: a deployment\'s own wording for the note and the held call', async () => {
  const texts = { heldNotRun: 'Not run: held.', note: (n) => `[${n.by} says: ${n.text}]` };
  const a = tool('a', async () => 'ran');
  const model = scripted([{ calls: [call('a', {})] }, { text: 'ok' }]);
  let first = true;
  const r = await runLoop({
    model, messages: base, tools: [a], texts,
    hold: async (p) => (p.kind === 'tool' && first ? ((first = false), { note: 'no' }) : {}),
    notes: () => (first ? [] : [{ by: 'op', text: 'no' }]),
  });
  assert.equal(r.steps[0].observation, 'Not run: held.');
  assert.equal(model.seen[1].messages.at(-1).content, '[op says: no]');
});

test('a call that answers with the held text stops the rest of that reply', async () => {
  const ran = [];
  const t = (name, out) => tool(name, async () => { ran.push(name); return out; }, { type: 'object', properties: {} });
  const guarded = t('guarded', DEFAULT_TEXTS.heldNotRun);
  const after = t('after', 'done');
  const model = scripted([{ calls: [call('guarded', {}), call('after', {})] }, { text: 'done' }]);
  const r = await runLoop({ model, messages: base, tools: [guarded, after] });
  assert.deepEqual(ran, ['guarded']);
  assert.deepEqual(r.steps.map(s => [s.tool, s.status]), [['guarded', 'held'], ['after', 'held']]);
});

test('a hold that throws stops the run', async () => {
  const model = scripted([{ text: 'never' }]);
  await assert.rejects(runLoop({ model, messages: base, tools: [], hold: async () => { throw new Error('stopped'); } }), /stopped/);
  assert.equal(model.seen.length, 0);
});

test('createAgent: system prompt, history and input become the messages', async () => {
  const model = scripted([{ text: 'hi' }]);
  const agent = createAgent({ model, system: 'be brief', tools: [] });
  const r = await agent.run('hello', { history: [user('earlier')] });
  assert.equal(r.output, 'hi');
  assert.deepEqual(model.seen[0].messages, [system('be brief'), user('earlier'), user('hello')]);
});
