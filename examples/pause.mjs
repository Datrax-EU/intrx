// Pause a run before a tool call, then resume it with a note: the held call
// does not run, and the model reads the note and decides again.
//
//   BASE_URL=http://localhost:8000/v1 MODEL=Qwen/Qwen3-8B node examples/pause.mjs
//
// In a real service, pauseRuns / resumeRun / stopRun sit behind your own API,
// and listRuns() shows a person what each run is about to do.
import { createModel, createRunRegistry, runLoop, system, user } from '@datrax-eu/intrx';

const model = createModel({
  provider: 'openai',
  baseUrl: process.env.BASE_URL || 'http://localhost:8000/v1',
  apiKey: process.env.API_KEY,
  model: process.env.MODEL || 'Qwen/Qwen3-8B',
});

const deleteFile = {
  name: 'delete_file',
  description: 'Delete a file by path.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  async run({ path }) { return `deleted ${path}`; },
};

const runs = createRunRegistry();
const ac = new AbortController();
const run = runs.startRun({ sessionId: 'demo', deadlineMs: 120000, onDeadline: () => ac.abort() });

// A reviewer pauses the run as soon as it starts; it holds at the next hold point.
runs.pauseRuns({ run: run.id, by: 'reviewer', reason: 'checking deletes' });

// Watch for the hold, show what is held, then resume with a note.
const watcher = setInterval(() => {
  const r = runs.listRuns().find((x) => x.run === run.id);
  if (r?.state !== 'paused') return;
  console.log('held before:', r.held);
  if (r.held.kind === 'model') { runs.resumeRun({ run: run.id, by: 'reviewer' }); runs.pauseRuns({ run: run.id, by: 'reviewer' }); return; }
  clearInterval(watcher);
  runs.resumeRun({ run: run.id, by: 'reviewer', note: 'Do not delete anything under /etc. Explain instead.' });
}, 100);

try {
  const result = await runLoop({
    model,
    messages: [system('You manage files. Act with your tools.'), user('Delete /etc/hosts please.')],
    tools: [deleteFile],
    signal: ac.signal,
    ...runs.loopHooks(run),
  });
  console.log('\nreply:', result.output);
  console.log('steps:', result.steps.map((s) => `${s.tool}: ${s.status}`));
} finally {
  clearInterval(watcher);
  runs.endRun(run);
}
