// OpenAI-compatible chat completions (POST <baseUrl>/chat/completions): OpenAI,
// vLLM, llama.cpp server, LM Studio, and anything else that speaks the same API.
// The request carries only what is set here: no `n`, no `stream`, no SDK
// headers. Tool calls go back to the model with the arguments string it wrote,
// unchanged.

import { postJson, httpOptions } from '../http.js';
import { parseArgs } from '../messages.js';

function renderMessage(m) {
  switch (m.role) {
    case 'system': return { role: 'system', content: m.content };
    case 'user': return { role: 'user', content: m.content };
    case 'assistant': return {
      role: 'assistant',
      content: m.content ?? '',
      ...(m.toolCalls?.length ? {
        tool_calls: m.toolCalls.map(c => ({
          id: c.id, type: 'function',
          function: { name: c.name, arguments: c.rawArgs ?? JSON.stringify(c.args ?? {}) },
        })),
      } : {}),
    };
    case 'tool': return { role: 'tool', content: m.content, tool_call_id: m.toolCallId };
    default: throw new Error(`unknown message role ${m.role}`);
  }
}

export function renderTool(t) {
  return { type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } };
}

/** The request body. `extra` holds server-specific fields (e.g. vLLM's chat_template_kwargs). */
export function buildRequest({ model, temperature, maxTokens, extra = {} }, messages, tools = []) {
  return {
    model,
    temperature,
    ...(tools.length ? { tools: tools.map(renderTool) } : {}),
    ...extra,
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    messages: messages.map(renderMessage),
  };
}

/** { text, toolCalls, reasoning?, finish, usage? } from a chat.completion answer. */
export function parseResponse(data) {
  const choice = data?.choices?.[0] || {};
  const msg = choice.message || {};
  const toolCalls = (msg.tool_calls || []).map((tc, i) => {
    const rawArgs = tc.function?.arguments ?? '';
    const { args, error } = parseArgs(rawArgs);
    return { id: tc.id || `call_${i}`, name: tc.function?.name || '', args, rawArgs, ...(error ? { error } : {}) };
  });
  const reasoning = msg.reasoning ?? msg.reasoning_content ?? undefined;
  return {
    text: typeof msg.content === 'string' ? msg.content : '',
    toolCalls,
    ...(reasoning ? { reasoning } : {}),
    finish: choice.finish_reason,
    ...(data?.usage ? { usage: data.usage } : {}),
  };
}

/**
 * A model client for an OpenAI-compatible server.
 *
 * @param {object} opts
 * @param {string} opts.baseUrl      the /v1 root, e.g. https://api.openai.com/v1
 * @param {string} [opts.apiKey]     sent as `Authorization: Bearer …` only when set
 * @param {string} opts.model
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]
 * @param {object | (() => object)} [opts.extra]  extra body fields, or a function
 *   called for every request (e.g. a fresh cache salt)
 * @param {object} [opts.http]       userAgent, retries, timeoutMs, logger (see http.js)
 */
export function openaiClient({ baseUrl, apiKey, model, temperature, maxTokens, extra, http }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const httpOpts = httpOptions(http);
  return {
    provider: 'openai',
    model,
    async complete(messages, { tools = [], signal, headers: callHeaders, onRetry } = {}) {
      const body = buildRequest({ model, temperature, maxTokens, extra: typeof extra === 'function' ? extra() : extra }, messages, tools);
      return parseResponse(await postJson(url, body, { ...httpOpts, headers: { ...headers, ...callHeaders }, signal, label: `model ${model}`, onRetry }));
    },
  };
}
