// IntrX messages: plain objects, the same for every model provider.
//
//   { role: 'system', content, cache? }       cache: true (or a TTL such as '1h') marks it
//                                             for Anthropic's prompt cache
//   { role: 'user', content }                 content: string, or parts:
//                                               { type: 'text', text }
//                                               { type: 'image_url', image_url: { url } }  (a data: URL)
//   { role: 'assistant', content, toolCalls? } toolCalls: [{ id, name, args, rawArgs?, error? }]
//   { role: 'tool', toolCallId, name, content }
//
// A tool call keeps `rawArgs`, the arguments string exactly as the model sent
// it, so the transcript sent back to the model repeats its own words, even
// when they were not valid JSON (`error` then says why).

export const system = (content, { cache } = {}) => ({ role: 'system', content, ...(cache ? { cache } : {}) });
export const user = (content) => ({ role: 'user', content });
export const assistant = (content, toolCalls = []) => ({
  role: 'assistant', content: content ?? '', ...(toolCalls.length ? { toolCalls } : {}),
});
export const toolResult = (call, content) => ({ role: 'tool', toolCallId: call.id, name: call.name, content: String(content ?? '') });

/** The text of any message content: a string, or the text parts of a list. */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(p => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : '')).join('');
  }
  return content == null ? '' : String(content);
}

/** Parse a tool call's arguments string; { args, error } where error is the parser's message. */
export function parseArgs(raw) {
  if (raw === undefined || raw === null || raw === '') return { args: {} };
  if (typeof raw === 'object') return { args: raw };
  try {
    const args = JSON.parse(raw);
    if (args && typeof args === 'object' && !Array.isArray(args)) return { args };
    return { args: {}, error: 'the arguments are not a JSON object' };
  } catch (e) {
    return { args: {}, error: e.message };
  }
}
