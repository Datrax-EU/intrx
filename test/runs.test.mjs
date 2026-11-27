// The run registry: the states a run moves through, what pause, resume and
// stop do at a hold point, and the deadline clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunRegistry, isRunStopped } from '../src/runs.js';
import { runLoop } from '../src/loop.js';
import { system, user } from '../src/messages.js';

const lines = [];
const reg = createRunRegistry({ log: (l) => lines.push(l), flowOf: (s) => String(s || '').split(':')[0] });
const { startRun, endRun, hold, takeNotes, pauseRuns, resumeRun, stopRun, listRuns, loopHooks } = reg;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const newRun = (extra = {}) => startRun({ sessionId: 'chat:t', deadlineMs: 60000, onDeadline: () => {}, pausable: true, ...extra });
const call = { name: 'add_member', args: { user: 'a@b', group: 'G', confirmationPhrase: 'yes' } };

test('flowOf groups sessions; the default flow is the session itself', () => {
  assert.equal(reg.flowOf('ticket-1:turn-2'), 'ticket-1');
  assert.equal(createRunRegistry().flowOf('s-1'), 's-1');
});

test('not paused: a hold point returns at once', async () => {
  const run = newRun();
  assert.deepEqual(await hold(run, { kind: 'model' }), { resumed: false });
  endRun(run);
});

test('pause, held before a tool call, listed with the call (secrets masked), resumed', async () => {
  const run = newRun();
  assert.equal(pauseRuns({ flow: 'chat', by: 'op' }).runs[0].state, 'pausing');
  const held = hold(run, { kind: 'tool', call });
  await sleep(5);
  const listed = listRuns().find(r => r.run === run.id);
  assert.equal(listed.state, 'paused');
  assert.deepEqual(listed.held, { kind: 'tool', tool: 'add_member', args: { user: 'a@b', group: 'G', confirmationPhrase: '<masked>' } });
  assert.ok(lines.some(l => l === `[pause] run ${run.id} held before add_member (user, group, confirmationPhrase) (session chat:t)`), 'the log names the arguments, not their values');
  assert.equal(resumeRun({ run: run.id, by: 'op' }).state, 'running');
  assert.deepEqual(await held, { resumed: true });
  endRun(run);
});

test('resume with a note: the hold says so, and the note waits for the model', async () => {
  const run = newRun();
  pauseRuns({ run: run.id, by: 'op' });
  const held = hold(run, { kind: 'tool', call });
  await sleep(5);
  resumeRun({ run: run.id, by: 'op', note: '  use group H  ' });
  assert.deepEqual(await held, { resumed: true, note: 'use group H' });
  assert.deepEqual(takeNotes(run), [{ by: 'op', text: 'use group H' }]);
  assert.deepEqual(takeNotes(run), []);
  endRun(run);
});

test('resume before the run reaches a hold point cancels the pause', async () => {
  const run = newRun();
  pauseRuns({ run: run.id, by: 'op' });
  resumeRun({ run: run.id, by: 'op' });
  assert.deepEqual(await hold(run, { kind: 'model' }), { resumed: false });
  endRun(run);
});

test('stop: at the hold, or at the next one for a running run; the held call is named', async () => {
  const a = newRun();
  pauseRuns({ run: a.id, by: 'op' });
  const held = hold(a, { kind: 'tool', call });
  await sleep(5);
  stopRun({ run: a.id, by: 'lead', reason: 'no' });
  await assert.rejects(held, (e) => isRunStopped(e) && e.stop.by === 'lead' && e.stop.held.tool === 'add_member');
  endRun(a);
  const b = newRun();
  stopRun({ run: b.id, by: 'lead' });
  await assert.rejects(hold(b, { kind: 'model' }), (e) => isRunStopped(e) && e.stop.held.kind === 'model');
  endRun(b);
});

test('the caller leaving while paused ends the hold with the abort', async () => {
  const ac = new AbortController();
  const run = newRun({ signal: ac.signal });
  pauseRuns({ run: run.id, by: 'op' });
  const held = hold(run, { kind: 'model' });
  await sleep(5);
  ac.abort();
  await assert.rejects(held, { name: 'AbortError' });
  endRun(run);
});

test('a hold reached after the run was aborted throws at once instead of waiting for the pause to expire', async () => {
  const ac = new AbortController();
  const run = newRun({ signal: ac.signal });
  pauseRuns({ run: run.id, by: 'op' });
  ac.abort();
  const started = Date.now();
  await assert.rejects(hold(run, { kind: 'model' }), (e) => e.name === 'AbortError');
  assert.ok(Date.now() - started < 100);
  endRun(run);
});

test('the deadline clock stops while paused and runs on after', async () => {
  let fired = 0;
  const run = newRun({ deadlineMs: 60, onDeadline: () => { fired++; } });
  pauseRuns({ run: run.id, by: 'op' });
  const held = hold(run, { kind: 'model' });
  await sleep(120);
  assert.equal(fired, 0, 'no deadline while paused');
  resumeRun({ run: run.id, by: 'op' });
  await held;
  await sleep(100);
  assert.equal(fired, 1, 'the rest of the deadline ran after the resume');
  endRun(run);
});

test('a pause nobody resolves expires as a stop', async () => {
  const r2 = createRunRegistry({ log: () => {}, pauseMaxMs: 30 });
  const run = r2.startRun({ sessionId: 's' });
  r2.pauseRuns({ run: run.id, by: 'op' });
  await assert.rejects(r2.hold(run, { kind: 'model' }), (e) => isRunStopped(e) && e.stop.expired === true);
  r2.endRun(run);
});

test('unknown runs and runs that cannot pause are answered plainly', () => {
  assert.equal(resumeRun({ run: 'r-00000000', by: 'op' }).status, 404);
  assert.equal(pauseRuns({ flow: 'none', by: 'op' }).status, 404);
  const lc = newRun({ sessionId: 'other:1', pausable: false });
  assert.equal(pauseRuns({ flow: 'other', by: 'op' }).runs[0].error, 'pause_unsupported');
  assert.equal(stopRun({ run: lc.id, by: 'op' }).status, 409);
  endRun(lc);
});

test('with runLoop: a pause pressed while the model thinks holds before its tool call; a note changes the plan', async () => {
  const run = newRun();
  const seen = [];
  let ran = 0;
  const replies = [
    { text: '', toolCalls: [{ id: 'c1', name: 'act', args: {}, rawArgs: '{}' }] },
    { text: 'changed my plan', toolCalls: [] },
  ];
  const model = {
    async complete(messages) {
      seen.push(messages.at(-1));
      if (seen.length === 1) pauseRuns({ run: run.id, by: 'op' });   // pressed while the model is busy
      return replies.shift();
    },
  };
  const act = { name: 'act', description: 'act', inputSchema: { type: 'object', properties: {} }, run: async () => { ran++; return 'acted'; } };
  const done = runLoop({ model, messages: [system('s'), user('u')], tools: [act], ...loopHooks(run) });
  await sleep(5);
  assert.equal(listRuns().find(r => r.run === run.id).held.tool, 'act');
  resumeRun({ run: run.id, by: 'op', note: 'do not act' });
  const r = await done;
  assert.equal(ran, 0);
  assert.deepEqual(r.steps.map(x => x.status), ['held']);
  assert.equal(r.output, 'changed my plan');
  assert.equal(seen.at(-1).content, '[Note from op while the run was paused: do not act]');
  endRun(run);
});
