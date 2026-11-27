// Ollama's native chat API (POST <baseUrl>/api/chat). The native API, not
// Ollama's OpenAI-compatible one, because only this one takes num_ctx: without
// it Ollama cuts the prompt at its small default context.

import { postJson, httpOptions } from '../http.js';

function images(content) {
  if (!Array.isArray(content)) return undefined;
  const out = content.filter(p => p?.type === 'image_url')
    .map(p => /^data:[^;,]+;base64,(.*)$/s.exec(String(p.image_url?.url || ''))?.[1]).filter(Boolean);
  return out.length ? out : undefined;
}
const text = (content) => Array.isArray(content) ? content.filter(p => p?.type === 'text').map(p => p.text).join('') : content;

function renderMessage(m) {
  switch (m.role) {
    case 'system': return { role: 'system', content: m.content };
    case 'user': { const imgs = images(m.content); return { role: 'user', content: text(m.content), ...(imgs ? { images: imgs } : {}) }; }
    case 'assistant': return {
      role: 'assistant', content: m.content ?? '',
      ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map(c => ({ function: { name: c.name, arguments: c.args ?? {} } })) } : {}),
    };
    case 'tool': return { role: 'tool', content: m.content, tool_name: m.name };
    default: throw new Error(`unknown message role ${m.role}`);
  }
}

/**
 * A model client for Ollama.
 *
 * @param {object} opts
 * @param {string} opts.baseUrl      e.g. http://localhost:11434
 * @param {string} opts.model
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]  num_predict
 * @param {number} [opts.numCtx]     context window; set it, Ollama's default is small
 * @param {string} [opts.keepAlive]  how long Ollama keeps the model loaded, e.g. '15m'
 * @param {boolean} [opts.think]     a thinking model's reasoning on or off
 * @param {object} [opts.http]       userAgent, retries, timeoutMs, logger (see http.js)
 */
export function ollamaClient({ baseUrl, model, temperature, maxTokens, numCtx, keepAlive, think, http }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/chat`;
  const httpOpts = httpOptions(http);
  let n = 0;
  return {
    provider: 'ollama',
    model,
    async complete(messages, { tools = [], signal, headers, onRetry } = {}) {
      const body = {
        model,
        messages: messages.map(renderMessage),
        ...(tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
        stream: false,
        think,
        keep_alive: keepAlive,
        options: { temperature, num_predict: maxTokens, num_ctx: numCtx },
      };
      const data = await postJson(url, body, { ...httpOpts, headers, signal, label: `model ${model}`, onRetry });
      const msg = data?.message || {};
      return {
        text: msg.content || '',
        toolCalls: (msg.tool_calls || []).map(tc => ({
          id: `ollama-${++n}`, name: tc.function?.name || '', args: tc.function?.arguments ?? {}, rawArgs: JSON.stringify(tc.function?.arguments ?? {}),
        })),
        finish: data?.done_reason,
        ...(data?.prompt_eval_count !== undefined ? { usage: { prompt_tokens: data.prompt_eval_count, completion_tokens: data.eval_count } } : {}),
      };
    },
  };
}
