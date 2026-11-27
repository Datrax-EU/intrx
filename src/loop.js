// The agent loop: ask the model, run the tools it calls, give it the results,
// until it answers without a tool call or the step limit is reached.
//
//   - Tool calls of one reply run one after another, in the model's order, so
//     a check before one call sees the effect of the call before it, and a
//     pause has a clear "next call". `parallel: true` runs them at once.
//   - Arguments that are not JSON, a tool that does not exist, and arguments
//     that fail the tool's schema come back to the model as an ordinary tool
//     result saying so. Nothing runs, and the model can correct itself.
//   - The caller's signal reaches every model and tool call; after an abort
//     nothing new starts.
//   - `offered()` is asked at every step, so a tool added during the run (by a
//     tool-search tool, say) can be called from the next step on.
//   - `hold` is called before every model call and every tool call: the place
//     where a run can be paused (see runs.js).

import { assistant, toolResult, user } from './messages.js';
import { renderSchema, checkArgs, describeIssues } from './schema.js';
import { abortError } from './http.js';

/**
 * Every text the loop shows the model or returns, so a deployment can keep the
 * wording its model was tuned on.
 */
export const DEFAULT_TEXTS = Object.freeze({
  /** The result of a call that did not run because the run was resumed with a note. */
  heldNotRun: 'Not run: the run was paused before this call and a note was added. Read the note, then decide again.',
  /** The message that carries a note given at a resume. */
  note: (n) => `[Note from ${n.by} while the run was paused: ${n.text}]`,
  /** `output` when the step limit ends the run (`stopped` is 'max-steps' either way). */
  stepLimit: '',
  invalidJson: (tool, error) => `Error: the arguments for ${tool} were not valid JSON (${error}). Nothing was run. Call it again with valid JSON arguments.`,
  unknownTool: (name, searchTool) => `Error: there is no tool called ${name}. Nothing was run. Use one of your tools` +
    (searchTool ? `, or ${searchTool} to search for one.` : '.'),
  invalidArgs: (tool, issues) => `Error: invalid arguments for ${tool}: ${describeIssues(issues)}. Nothing was run.`,
});

/**
 * @typedef {object} ToolDefinition
 * @property {string} name
 * @property {string} description
 * @property {object} inputSchema   JSON Schema of the arguments (type: object)
 * @property {(args: object, ctx: { signal?: AbortSignal }) => Promise<unknown>} run
 *   its return value, as a string, is the tool result the model reads
 * @property {(issues: object[], args: object) => string} [invalidArgs]
 *   the result when the arguments fail the schema (default: texts.invalidArgs)
 */

/**
 * @typedef {object} Step
 * @property {string} tool
 * @property {object | string} args   the arguments; the raw string when they were not JSON
 * @property {string} callId
 * @property {'ok' | 'invalid-args' | 'unknown-tool' | 'held'} status
 * @property {string} observation      what the model was given as the result
 */

// The rendered form of a tool definition, per schema mode.
const rendered = { full: new WeakMap(), simplified: new WeakMap() };
function shown(def, mode) {
  const cache = rendered[mode] || rendered.full;
  let r = cache.get(def);
  if (!r) {
    r = { name: def.name, description: def.description, parameters: renderSchema(def.inputSchema, mode) };
    cache.set(def, r);
  }
  return r;
}

async function runCall(call, byName, { signal, searchTool, texts, mode }) {
  if (call.error) return { status: 'invalid-args', observation: texts.invalidJson(call.name, call.error) };
  const def = byName.get(call.name);
  if (!def) return { status: 'unknown-tool', observation: texts.unknownTool(call.name, searchTool) };
  const { args, issues } = checkArgs(call.args, shown(def, mode).parameters);
  if (issues.length) {
    return { status: 'invalid-args', observation: def.invalidArgs ? def.invalidArgs(issues, call.args) : texts.invalidArgs(call.name, issues) };
  }
  const observation = await def.run(args, { signal });
  return { status: 'ok', observation: String(observation ?? '') };
}

/**
 * One agent run.
 *
 * @param {object} opts
 * @param {{ complete: Function }} opts.model  a model client (model.js)
 * @param {object[]} opts.messages  the conversation so far: system, history, the new input
 * @param {() => ToolDefinition[]} [opts.offered]  the tools the model is shown this step
 *   (default: every tool in `tools`)
 * @param {ToolDefinition[] | Map<string, ToolDefinition>} opts.tools  every tool that may
 *   run; wider than `offered` when a tool can run before it is shown
 * @param {number} [opts.maxSteps]   model calls at most (default 15)
 * @param {AbortSignal} [opts.signal]
 * @param {(point: { kind: 'model' | 'tool', step: number, call?: object }) => Promise<{ note?: string } | void>} [opts.hold]
 *   called before each model call and each tool call. Resolves to { note } when
 *   a person resumed with a note: that call and the rest of the reply do not
 *   run. Throws to stop the run.
 * @param {() => { by: string, text: string }[]} [opts.notes]
 *   notes given at a resume, shown to the model before its next step
 * @param {(r: { step: number, call: object, status: string, observation: string }) => void} [opts.onToolResult]
 *   after each tool call (including the ones that did not run)
 * @param {boolean} [opts.parallel]  run a reply's tool calls at once (default false)
 * @param {'full' | 'simplified'} [opts.schemaMode]  how tool schemas are shown (default 'full')
 * @param {string} [opts.searchTool] the name of a tool that finds other tools; the
 *   unknown-tool answer points to it when it is offered
 * @param {Partial<typeof DEFAULT_TEXTS>} [opts.texts]
 * @returns {Promise<{ output: string, steps: Step[], stopped?: 'max-steps' }>}
 */
export async function runLoop({
  model, messages, tools, offered, maxSteps = 15, signal, hold, notes, onToolResult,
  parallel = false, schemaMode = 'full', searchTool, texts: textOpts,
}) {
  const texts = { ...DEFAULT_TEXTS, ...textOpts };
  const byName = tools instanceof Map ? tools : new Map((tools || []).map(t => [t.name, t]));
  const shownTools = offered || (() => [...byName.values()]);
  const transcript = [...messages];
  const steps = [];
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) throw abortError(signal);
    await hold?.({ kind: 'model', step });
    for (const n of notes?.() || []) transcript.push(user(texts.note(n)));
    const now = shownTools();
    const reply = await model.complete(transcript, { tools: now.map(t => shown(t, schemaMode)), signal });
    if (!reply.toolCalls.length) return { output: reply.text, steps };
    transcript.push(assistant(reply.text, reply.toolCalls));
    const canSearch = searchTool && now.some(t => t.name === searchTool) ? searchTool : undefined;
    const ctx = { signal, searchTool: canSearch, texts, mode: schemaMode };
    let heldWithNote = false;
    const one = async (call) => {
      if (signal?.aborted) throw abortError(signal);
      if (!heldWithNote && !parallel) heldWithNote = !!(await hold?.({ kind: 'tool', step, call }))?.note;
      if (heldWithNote) return { call, status: 'held', observation: texts.heldNotRun };
      const r = await runCall(call, byName, ctx);
      // A tool can answer with the held text itself (a check inside it was
      // resumed with a note): the rest of this reply does not run either.
      if (r.observation === texts.heldNotRun) { heldWithNote = true; return { call, ...r, status: 'held' }; }
      return { call, ...r };
    };
    const results = [];
    if (parallel) {
      // One hold point for the whole reply: its calls start together.
      heldWithNote = !!(await hold?.({ kind: 'tool', step, call: reply.toolCalls[0] }))?.note;
      results.push(...await Promise.all(reply.toolCalls.map(one)));
    } else {
      for (const call of reply.toolCalls) results.push(await one(call));
    }
    for (const { call, status, observation } of results) {
      onToolResult?.({ step, call, status, observation });
      steps.push({ tool: call.name, args: call.error ? call.rawArgs : call.args, callId: call.id, status, observation });
      transcript.push(toolResult(call, observation));
    }
  }
  return { output: texts.stepLimit, steps, stopped: 'max-steps' };
}
