// Model clients. Every provider returns the same shape:
//
//   { provider, model, complete(messages, { tools, signal, headers, onRetry }) }
//     -> { text, toolCalls: [{ id, name, args, rawArgs, error? }], finish, reasoning?, usage? }
//
// `tools` are { name, description, parameters } with `parameters` a JSON Schema
// (the loop renders them from the tool definitions; see schema.js).
//
// instrument() wraps a client with hooks for timing, logging or tracing each
// call, without changing what is sent.

import { openaiClient } from './providers/openai.js';
import { anthropicClient } from './providers/anthropic.js';
import { ollamaClient } from './providers/ollama.js';

const PROVIDERS = { openai: openaiClient, anthropic: anthropicClient, ollama: ollamaClient };

/**
 * A model client for `provider` ('openai' for any OpenAI-compatible server,
 * 'anthropic', 'ollama'). The other options go to that provider's client.
 */
export function createModel({ provider, ...opts }) {
  const make = PROVIDERS[provider];
  if (!make) throw new Error(`unknown provider ${provider}: use one of ${Object.keys(PROVIDERS).join(', ')}`);
  return make(opts);
}

/**
 * Wrap a client so every call is reported.
 *
 * @param {object} client
 * @param {object} hooks
 * @param {(purpose: string) => Record<string,string>} [hooks.headers]
 *   extra HTTP headers for a call (e.g. to tag it for a recording proxy)
 * @param {(info: object) => void} [hooks.onCall]
 *   after every call: { purpose, ms, finish?, tool_calls?, prompt_tokens?,
 *   completion_tokens?, retries?, error? }
 * @param {() => string} [hooks.purpose]
 *   the purpose of a call that names none (default 'agent')
 *
 * complete() then also takes `purpose`, a name for why the call was made.
 */
export function instrument(client, { headers, onCall, purpose: defaultPurpose = () => 'agent' } = {}) {
  const complete = async (messages, { purpose = defaultPurpose(), ...rest } = {}) => {
    const started = Date.now();
    let retries = 0;
    const extra = headers?.(purpose);
    const counted = {
      ...rest,
      ...(extra ? { headers: { ...rest.headers, ...extra } } : {}),
      onRetry: () => { retries++; rest.onRetry?.(); },
    };
    try {
      const r = await client.complete(messages, counted);
      onCall?.({
        purpose, ms: Date.now() - started, finish: r.finish, tool_calls: r.toolCalls.length,
        ...(r.usage ? { prompt_tokens: r.usage.prompt_tokens, completion_tokens: r.usage.completion_tokens } : {}),
        ...(retries ? { retries } : {}),
      });
      return r;
    } catch (e) {
      onCall?.({ purpose, ms: Date.now() - started, error: String(e?.message || e).slice(0, 300), ...(retries ? { retries } : {}) });
      throw e;
    }
  };
  return { ...client, complete };
}
