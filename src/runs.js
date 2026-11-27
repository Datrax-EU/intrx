// Running agent runs, and pausing them.
//
// A registry keeps the runs in progress. A person (or another program) can
// pause a run, or every run of a flow, then resume it, resume it with a note,
// or stop it. A pause takes effect at the run's next hold point: before a model
// call or a tool call (runLoop's `hold`). A call already in flight finishes
// first, so the run is "pausing" until it reaches the hold point, then "paused".
//
// While paused, the run's deadline clock stops. A pause that nobody resolves
// ends as a stop after `pauseMaxMs` (10 min by default); a run never resumes on
// its own. When the run's signal aborts (its caller gave up), a hold ends with
// the abort.
//
// Every pause, resume, stop and expiry writes one `[pause]` line to `log`. The
// lines name the tool held and its argument NAMES only; listRuns() shows the
// values, with secret-looking keys masked.

import { randomBytes } from 'node:crypto';
import { abortError } from './http.js';

const SECRET_KEY = /pass(word)?|secret|token|key|phrase|credential/i;

/** Thrown at a hold point once a run has been stopped. */
export class RunStopped extends Error {
  constructor(stop) {
    super(`run stopped by ${stop.by}`);
    this.name = 'RunStopped';
    this.stop = stop;
  }
}
export const isRunStopped = (e) => e?.name === 'RunStopped';

export const newRunId = () => `r-${randomBytes(4).toString('hex')}`;

/**
 * @param {object} [opts]
 * @param {(sessionId: string) => string} [opts.flowOf]  the flow a session belongs
 *   to (runs of one flow can be paused together); default: the session itself
 * @param {number | (() => number)} [opts.pauseMaxMs]  how long a pause may last
 *   before it ends as a stop (default 10 min)
 * @param {(line: string) => void} [opts.log]  default console.log
 * @param {RegExp} [opts.secretKey]  argument names masked in listRuns()
 */
export function createRunRegistry({ flowOf = (s) => String(s || ''), pauseMaxMs = 10 * 60 * 1000, log = (l) => console.log(l), secretKey = SECRET_KEY } = {}) {
  const runs = new Map();
  const maxMs = () => Number(typeof pauseMaxMs === 'function' ? pauseMaxMs() : pauseMaxMs);
  const mask = (args) => Object.fromEntries(Object.entries(args || {}).map(([k, v]) => [k, secretKey.test(k) ? '<masked>' : v]));
  const sessionNote = (run) => `(session ${run.sessionId || 'n/a'})`;

  /**
   * Start a run. `deadlineMs` and `onDeadline` replace the run's plain timer, so
   * the clock can stop while the run is paused. A run that is not `pausable` is
   * listed but cannot be paused (e.g. a run without hold points).
   */
  function startRun({ id = newRunId(), sessionId, deadlineMs, onDeadline, signal, pausable = true } = {}) {
    const run = {
      id,
      sessionId,
      flow: flowOf(sessionId),
      pausable: !!pausable,
      started: Date.now(),
      state: 'running',          // running | pausing | paused | stopping
      pause: null,               // { by, reason, at }
      held: null,                // { kind: 'model' | 'tool', tool?, args? }
      stop: null,                // { by, reason, at, expired?, held? }
      notes: [],                 // resume-with-note texts not yet given to the model
      events: [],                // pauses, resumes and stops, in order
      waiters: null,             // resolve/reject of the current hold
      signal,
    };

    // ---- deadline that can stop while paused
    let remaining = deadlineMs;
    let since = Date.now();
    const timed = deadlineMs !== undefined && onDeadline;
    let timer = timed ? setTimeout(onDeadline, remaining) : null;
    let expiry = null;
    run.clock = {
      stop() { if (!timer) return; clearTimeout(timer); timer = null; remaining -= Date.now() - since; },
      start() { if (timer || !timed) return; since = Date.now(); timer = setTimeout(onDeadline, Math.max(0, remaining)); },
      clear() { clearTimeout(timer); timer = null; clearTimeout(expiry); },
      expiry(ms, fn) { clearTimeout(expiry); expiry = ms ? setTimeout(fn, ms) : null; },
    };

    runs.set(run.id, run);
    return run;
  }

  /** The run has ended (answered, failed or aborted). */
  function endRun(run) {
    if (!run) return;
    run.clock.clear();
    if (run.state === 'pausing') log(`[pause] run ${run.id} ended before it reached a hold point; the pause by ${run.pause?.by} had no effect ${sessionNote(run)}`);
    if (run.notes.length) log(`[pause] run ${run.id} ended with ${run.notes.length} note(s) the model never read: no model step followed the resume ${sessionNote(run)}`);
    runs.delete(run.id);
  }

  function describeHeld(point) {
    if (point?.kind !== 'tool') return { kind: 'model' };
    return { kind: 'tool', tool: point.call?.name, args: mask(point.call?.args) };
  }

  /**
   * A hold point: before a model call ({ kind: 'model' }) or a tool call
   * ({ kind: 'tool', call }). Returns at once while the run is not paused.
   * Otherwise waits, and resolves to:
   *   { resumed: true }                 continue as planned
   *   { resumed: true, note: '…' }      a note was added: the held tool call must not run
   * or throws RunStopped (stopped or expired) or the abort error (caller gone).
   */
  async function hold(run, point) {
    if (!run) return { resumed: false };
    if (run.state === 'stopping') throw new RunStopped({ ...run.stop, held: describeHeld(point) });
    if (run.state !== 'pausing' && run.state !== 'paused') return { resumed: false };
    // The run is already over (deadline, caller gone): an abort listener added
    // now would never fire, and the hold would wait until the pause expired.
    if (run.signal?.aborted) throw abortError(run.signal);
    run.state = 'paused';
    run.held = describeHeld(point);
    run.clock.stop();
    run.clock.expiry(maxMs(), () => expire(run));
    log(`[pause] run ${run.id} held before ${run.held.kind === 'tool' ? `${run.held.tool} (${Object.keys(run.held.args || {}).join(', ') || 'no arguments'})` : 'a model call'} ${sessionNote(run)}`);
    try {
      return await new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError(run.signal));
        run.signal?.addEventListener('abort', onAbort, { once: true });
        run.waiters = {
          resolve: (v) => { run.signal?.removeEventListener('abort', onAbort); resolve(v); },
          reject: (e) => { run.signal?.removeEventListener('abort', onAbort); reject(e); },
        };
      });
    } finally {
      run.waiters = null;
      run.held = null;
      run.clock.expiry(0);
      if (run.state !== 'stopping') run.clock.start();
    }
  }

  /** Notes given at a resume and not yet handed to the model (cleared). */
  function takeNotes(run) {
    if (!run || !run.notes.length) return [];
    const n = run.notes;
    run.notes = [];
    return n;
  }

  /** runLoop's `hold` and `notes` options for one run. */
  const loopHooks = (run) => (run ? { hold: (point) => hold(run, point), notes: () => takeNotes(run) } : {});

  // ---- actions ---------------------------------------------------------------

  function listRuns() {
    return [...runs.values()].map(r => ({
      run: r.id, session: r.sessionId || null, flow: r.flow, state: r.state, pausable: r.pausable,
      started: new Date(r.started).toISOString(),
      ...(r.pause ? { paused: { by: r.pause.by, at: new Date(r.pause.at).toISOString(), ...(r.pause.reason ? { reason: r.pause.reason } : {}) } } : {}),
      ...(r.held ? { held: r.held } : {}),
    }));
  }

  const result = (run, extra = {}) => ({ run: run.id, session: run.sessionId || null, state: run.state, ...extra });

  /** Pause one run (`run`) or every run of a flow (`flow`). */
  function pauseRuns({ run: id, flow, by, reason }) {
    const targets = id ? [runs.get(id)].filter(Boolean) : [...runs.values()].filter(r => r.flow === flow);
    if (!targets.length) return { error: 'no_such_run', status: 404 };
    const out = [];
    for (const r of targets) {
      if (!r.pausable) { out.push(result(r, { error: 'pause_unsupported' })); continue; }
      if (r.state !== 'running') { out.push(result(r)); continue; }
      r.state = 'pausing';
      r.pause = { by, reason: reason || '', at: Date.now() };
      r.events.push({ what: 'paused', by, at: new Date().toISOString(), ...(reason ? { reason } : {}) });
      log(`[pause] run ${r.id} paused by ${by}${reason ? `: ${reason}` : ''} ${sessionNote(r)}`);
      out.push(result(r));
    }
    return { runs: out };
  }

  function resumeRun({ run: id, by, note }) {
    const r = runs.get(id);
    if (!r) return { error: 'no_such_run', status: 404 };
    if (r.state !== 'paused' && r.state !== 'pausing') return { error: 'not_paused', status: 409, ...result(r) };
    const text = typeof note === 'string' ? note.trim().slice(0, 2000) : '';
    log(`[pause] run ${r.id} resumed by ${by}${text ? ' with a note' : ''} ${sessionNote(r)}`);
    r.events.push({ what: 'resumed', by, at: new Date().toISOString(), ...(text ? { note: text } : {}) });
    const wasHeld = r.state === 'paused';
    r.state = 'running';
    r.pause = null;
    if (text) r.notes.push({ by, text });
    if (wasHeld) r.waiters?.resolve({ resumed: true, ...(text ? { note: text } : {}) });
    return result(r);
  }

  function stopRun({ run: id, by, reason }) {
    const r = runs.get(id);
    if (!r) return { error: 'no_such_run', status: 404 };
    if (!r.pausable) return { error: 'pause_unsupported', status: 409, ...result(r) };
    if (r.state === 'stopping') return result(r);
    return stop(r, { by, reason: reason || '' });
  }

  function stop(r, s) {
    r.stop = { ...s, at: Date.now() };
    r.events.push({ what: s.expired ? 'expired' : 'stopped', by: s.by, at: new Date().toISOString(), ...(s.reason ? { reason: s.reason } : {}) });
    const held = r.held;
    r.state = 'stopping';
    log(`[pause] run ${r.id} ${s.expired ? `stopped: the pause by ${r.pause?.by} expired after ${Math.round(maxMs() / 1000)} s` : `stopped by ${s.by}${s.reason ? `: ${s.reason}` : ''}`} ${sessionNote(r)}`);
    r.waiters?.reject(new RunStopped({ ...r.stop, held }));
    return result(r);
  }

  function expire(r) {
    if (r.state === 'paused') stop(r, { by: r.pause?.by || 'nobody', reason: 'the pause was not resolved in time', expired: true });
  }

  const getRun = (id) => runs.get(id);

  return { startRun, endRun, hold, takeNotes, loopHooks, listRuns, pauseRuns, resumeRun, stopRun, getRun, flowOf };
}
