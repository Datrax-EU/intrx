// A small convenience over runLoop: a model, a system prompt and tools, kept
// together, run once per input.

import { runLoop } from './loop.js';
import { system as systemMessage, user } from './messages.js';

/**
 * @param {object} opts
 * @param {{ complete: Function }} opts.model
 * @param {string | object} [opts.system]  a system prompt, or a system message
 * @param {import('./loop.js').ToolDefinition[]} [opts.tools]
 * Any other runLoop option (offered, maxSteps, hold, notes, onToolResult,
 * parallel, schemaMode, searchTool, texts) is used for every run.
 */
export function createAgent({ model, system, tools = [], ...loopOpts }) {
  const sys = system === undefined ? [] : [typeof system === 'string' ? systemMessage(system) : system];
  return {
    /**
     * Run once. `input` is a string, a message, or a list of messages.
     * @param {string | object | object[]} input
     * @param {{ history?: object[] } & Record<string, unknown>} [opts]  history, plus
     *   runLoop options for this run only (signal, hold, notes…)
     */
    run(input, { history = [], ...runOpts } = {}) {
      const inputs = Array.isArray(input) ? input : [typeof input === 'string' ? user(input) : input];
      return runLoop({ model, tools, ...loopOpts, ...runOpts, messages: [...sys, ...history, ...inputs] });
    },
  };
}
