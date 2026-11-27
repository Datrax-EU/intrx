// The examples run end to end against a fake OpenAI-compatible server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { fakeServer } from './fake-server.mjs';

const run = promisify(execFile);
const example = (name) => fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
const answer = (message) => ({ json: { choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] } });

test('basic.mjs: one tool call, then the answer', async () => {
  const srv = await fakeServer((r) => (r.body.messages.at(-1).role === 'tool'
    ? answer({ content: 'Yes, take an umbrella.' })
    : answer({ content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Bucharest"}' } }] })));
  try {
    const { stdout } = await run(process.execPath, [example('basic.mjs')], { env: { ...process.env, BASE_URL: srv.url, MODEL: 'fake' } });
    assert.match(stdout, /Yes, take an umbrella\./);
    assert.match(stdout, /get_weather\(\{"city":"Bucharest"\}\) -> ok: Bucharest: 14 °C/);
  } finally { srv.close(); }
});

test('pause.mjs: the delete is held, the note is read, nothing is deleted', async () => {
  const srv = await fakeServer((r) => {
    const last = r.body.messages.at(-1);
    if (last.role === 'user' && last.content.startsWith('[Note from reviewer')) return answer({ content: 'I will not delete /etc/hosts.' });
    return answer({ content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'delete_file', arguments: '{"path":"/etc/hosts"}' } }] });
  });
  try {
    const { stdout } = await run(process.execPath, [example('pause.mjs')], { env: { ...process.env, BASE_URL: srv.url, MODEL: 'fake' } });
    assert.match(stdout, /held before: \{ kind: 'tool', tool: 'delete_file'/);
    assert.match(stdout, /reply: I will not delete \/etc\/hosts\./);
    assert.match(stdout, /delete_file: held/);
  } finally { srv.close(); }
});
