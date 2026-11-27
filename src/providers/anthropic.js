// Anthropic Messages API (POST <baseUrl>/v1/messages), non-streaming.
//
// Sends temperature only (no top_p / top_k). Prompt caching: a system message
// with `cache` set is marked, and so is the last tool (`cacheTools`, on by
// default), so the tool list and the system prompt are read from the cache on
// the next call. `cacheTtl` sets the cache lifetime ('1h'; the API's default is
// five minutes); some lifetimes need a beta header, passed in `betas`.

import { postJson, httpOptions } from '../http.js';

const cacheControl = (ttl) => ({ type: 'ephemeral', ...(ttl ? { ttl } : {}) });

function imagePart(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(url || ''));
  return m
    ? { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }
    : { type: 'image', source: { type: 'url', url } };
}

function userContent(content) {
  if (!Array.isArray(content)) return content;
  return content.map(p => (p?.type === 'image_url' ? imagePart(p.image_url?.url) : p?.type === 'text' ? { type: 'text', text: p.text } : p));
}

// Consecutive tool results become one user message, as the API requires.
function renderMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      const block = { type: 'tool_result', content: m.content, tool_use_id: m.toolCallId };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every(b => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
      continue;
    }
    if (m.role === 'assistant') {
      if (!m.toolCalls?.length) { out.push({ role: 'assistant', content: m.content ?? '' }); continue; }
      out.push({
        role: 'assistant',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.toolCalls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} })),
        ],
      });
      continue;
    }
    out.push({ role: 'user', content: userContent(m.content) });
  }
  return out;
}

// `cache: true` uses the API's default lifetime; a string is the lifetime.
function renderSystem(messages) {
  const sys = messages.filter(m => m.role === 'system');
  if (!sys.length) return undefined;
  if (sys.length === 1 && !sys[0].cache) return sys[0].content;
  return sys.map(m => ({
    type: 'text', text: m.content,
    ...(m.cache ? { cache_control: cacheControl(typeof m.cache === 'string' ? m.cache : undefined) } : {}),
  }));
}

/**
 * The request body.
 * `thinking` is sent as given (e.g. { type: 'disabled' }) and left out when unset.
 */
export function buildRequest({ model, temperature, maxTokens = 4096, thinking, cacheTools = true, cacheTtl }, messages, tools = []) {
  const rendered = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  if (rendered.length && cacheTools) rendered[rendered.length - 1] = { ...rendered[rendered.length - 1], cache_control: cacheControl(cacheTtl) };
  const system = renderSystem(messages);
  return {
    model,
    temperature,
    max_tokens: maxTokens,
    ...(rendered.length ? { tools: rendered } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    messages: renderMessages(messages),
    ...(system !== undefined ? { system } : {}),
  };
}

export function parseResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  return {
    text: blocks.filter(b => b.type === 'text').map(b => b.text).join(''),
    toolCalls: blocks.filter(b => b.type === 'tool_use')
      .map(b => ({ id: b.id, name: b.name, args: b.input ?? {}, rawArgs: JSON.stringify(b.input ?? {}) })),
    finish: data?.stop_reason,
    ...(data?.usage ? { usage: { prompt_tokens: data.usage.input_tokens, completion_tokens: data.usage.output_tokens, ...data.usage } } : {}),
  };
}

/**
 * A model client for the Anthropic Messages API.
 *
 * @param {object} opts
 * @param {string} [opts.baseUrl]    default https://api.anthropic.com
 * @param {string} opts.apiKey
 * @param {string} opts.model
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]  default 4096
 * @param {object} [opts.thinking]   sent as given, e.g. { type: 'disabled' }
 * @param {boolean} [opts.cacheTools] mark the last tool for the prompt cache (default true)
 * @param {string} [opts.cacheTtl]   cache lifetime for the tools, e.g. '1h'
 * @param {string[]} [opts.betas]    sent as the anthropic-beta header
 * @param {string} [opts.version]    anthropic-version header, default 2023-06-01
 * @param {object} [opts.http]       userAgent, retries, timeoutMs, logger (see http.js)
 */
export function anthropicClient({ baseUrl, apiKey, model, temperature, maxTokens, thinking, cacheTools, cacheTtl, betas = [], version = '2023-06-01', http }) {
  const url = `${(baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')}/v1/messages`;
  const headers = {
    'x-api-key': apiKey || '',
    'anthropic-version': version,
    ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
  };
  const httpOpts = httpOptions(http);
  return {
    provider: 'anthropic',
    model,
    async complete(messages, { tools = [], signal, headers: callHeaders, onRetry } = {}) {
      const body = buildRequest({ model, temperature, maxTokens, thinking, cacheTools, cacheTtl }, messages, tools);
      return parseResponse(await postJson(url, body, { ...httpOpts, headers: { ...headers, ...callHeaders }, signal, label: `model ${model}`, onRetry }));
    },
  };
}
