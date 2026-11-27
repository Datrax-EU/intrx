// Splits a document into overlapping chunks for a knowledge base: a port of
// LangChain's RecursiveCharacterTextSplitter (@langchain/textsplitters 0.1),
// with its defaults (separators "\n\n", "\n", " ", ""; separators kept on the
// following piece). It produces the SAME chunks, with the same `loc.lines`
// metadata, so a store filled by LangChain and one filled by IntrX look the
// same to a retriever. test/splitter.test.mjs checks it against chunks
// LangChain produced.

const SEPARATORS = ['\n\n', '\n', ' ', ''];

const escape = (s) => s.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');

function splitOnSeparator(text, separator) {
  const splits = separator ? text.split(new RegExp(`(?=${escape(separator)})`)) : text.split('');
  return splits.filter(s => s !== '');
}

function joinDocs(docs, separator) {
  const text = docs.join(separator).trim();
  return text === '' ? null : text;
}

function mergeSplits(splits, separator, { chunkSize, chunkOverlap, warn }) {
  const docs = [];
  const current = [];
  let total = 0;
  for (const d of splits) {
    const len = d.length;
    if (total + len + current.length * separator.length > chunkSize) {
      if (total > chunkSize) warn?.(`[intrx] created a chunk of size ${total}, longer than ${chunkSize}`);
      if (current.length > 0) {
        const doc = joinDocs(current, separator);
        if (doc !== null) docs.push(doc);
        // Drop pieces from the front until what is left fits as the overlap.
        while (total > chunkOverlap || (total + len + current.length * separator.length > chunkSize && total > 0)) {
          total -= current[0].length;
          current.shift();
        }
      }
    }
    current.push(d);
    total += len;
  }
  const doc = joinDocs(current, separator);
  if (doc !== null) docs.push(doc);
  return docs;
}

function splitRecursive(text, separators, opts) {
  const out = [];
  let separator = separators[separators.length - 1];
  let rest;
  for (let i = 0; i < separators.length; i++) {
    const s = separators[i];
    if (s === '') { separator = s; break; }
    if (text.includes(s)) { separator = s; rest = separators.slice(i + 1); break; }
  }
  let good = [];
  for (const s of splitOnSeparator(text, separator)) {
    if (s.length < opts.chunkSize) { good.push(s); continue; }
    if (good.length) { out.push(...mergeSplits(good, '', opts)); good = []; }
    if (!rest) out.push(s);
    else out.push(...splitRecursive(s, rest, opts));
  }
  if (good.length) out.push(...mergeSplits(good, '', opts));
  return out;
}

/**
 * The chunks of `text`.
 * @param {string} text
 * @param {{ chunkSize?: number, chunkOverlap?: number, warn?: (msg: string) => void }} [opts]
 *   warn: told when a piece longer than chunkSize could not be split further
 *   (default console.warn).
 */
export function splitText(text, { chunkSize = 1000, chunkOverlap = 200, warn = (m) => console.warn(m) } = {}) {
  if (chunkOverlap >= chunkSize) throw new Error('Cannot have chunkOverlap >= chunkSize');
  return splitRecursive(text, SEPARATORS, { chunkSize, chunkOverlap, warn });
}

const newLines = (text, start, end) => (text.slice(start, end).match(/\n/g) || []).length;

/**
 * Chunks of `text` as { pageContent, metadata }, each with a copy of `metadata`
 * plus loc.lines { from, to }: the line numbers in the original text.
 * @param {string} text
 * @param {object} [metadata]
 * @param {{ chunkSize?: number, chunkOverlap?: number, warn?: (msg: string) => void }} [opts]
 */
export function createDocuments(text, metadata = {}, opts) {
  const docs = [];
  let line = 1;
  let prev = null;
  let prevIndex = -1;
  for (const chunk of splitText(text, opts)) {
    const index = text.indexOf(chunk, prevIndex + 1);
    if (prev === null) {
      line += newLines(text, 0, index);
    } else {
      const prevEnd = prevIndex + prev.length;
      if (prevEnd < index) line += newLines(text, prevEnd, index);
      else if (prevEnd > index) line -= newLines(text, index, prevEnd);
    }
    const count = newLines(chunk);
    const loc = metadata.loc && typeof metadata.loc === 'object' ? { ...metadata.loc } : {};
    loc.lines = { from: line, to: line + count };
    docs.push({ pageContent: chunk, metadata: { ...metadata, loc } });
    line += count;
    prev = chunk;
    prevIndex = index;
  }
  return docs;
}
