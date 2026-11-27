// Retrieval helpers: embeddings from Ollama (/api/embed), a vector store on
// Qdrant (REST), and an ingest store that splits, embeds and writes documents.
//
// Points are stored as { id, vector, payload: { content, metadata } }, the
// layout LangChain's QdrantVectorStore uses, so a collection written by either
// can be read by the other. The collection is checked when asked (exists()) and
// created before a write that needs it, not before every search.

import { randomUUID } from 'node:crypto';
import { postJson, httpOptions, httpDefaults } from './http.js';
import { createDocuments } from './splitter.js';

const trim = (u) => String(u || '').replace(/\/+$/, '');
const required = (v, what) => { if (!v) throw new Error(`${what} is required`); return v; };

// ---- Embeddings --------------------------------------------------------------

/**
 * Embeddings from an Ollama server.
 * @param {{ url: string, model: string, truncate?: boolean, http?: object }} opts
 *   truncate: false (the default) makes an over-long input an error instead of
 *   a silent cut.
 * @returns {{ embedDocuments(texts: string[], o?: { signal?: AbortSignal }): Promise<number[][]>,
 *             embedQuery(text: string, o?: { signal?: AbortSignal }): Promise<number[]> }}
 */
export function ollamaEmbedder({ url, model, truncate = false, http } = {}) {
  const base = () => trim(required(typeof url === 'function' ? url() : url, 'ollamaEmbedder: url'));
  const name = () => required(typeof model === 'function' ? model() : model, 'ollamaEmbedder: model');
  const httpOpts = httpOptions(http);
  const embedDocuments = async (texts, { signal } = {}) => {
    if (!texts.length) return [];
    const data = await postJson(`${base()}/api/embed`, { model: name(), input: texts, truncate }, { ...httpOpts, signal, label: 'embed' });
    return data.embeddings;
  };
  return { embedDocuments, embedQuery: async (text, opts) => (await embedDocuments([text], opts))[0] };
}

// ---- Qdrant ------------------------------------------------------------------

/**
 * A Qdrant collection over REST.
 * @param {{ url: string | (() => string), collection: string | (() => string), apiKey?: string, userAgent?: string, distance?: string }} opts
 *   url and collection may be functions, read at every call.
 */
export function qdrantStore({ url, collection, apiKey, userAgent, distance = 'Cosine' } = {}) {
  const base = () => trim(required(typeof url === 'function' ? url() : url, 'qdrantStore: url'));
  const name = () => required(typeof collection === 'function' ? collection() : collection, 'qdrantStore: collection');
  const col = (rest = '') => `/collections/${encodeURIComponent(name())}${rest}`;

  async function call(method, path, body) {
    const res = await fetch(`${base()}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'user-agent': userAgent ?? httpDefaults().userAgent, ...(apiKey ? { 'api-key': apiKey } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(`Qdrant ${method} ${path}: HTTP ${res.status} ${data?.status?.error || ''}`.trim());
      e.status = res.status;
      throw e;
    }
    return data.result;
  }

  const store = {
    async exists() {
      try { await call('GET', col()); return true; } catch (e) { if (e.status === 404) return false; throw e; }
    },
    create: (size) => call('PUT', col(), { vectors: { size, distance } }),
    drop: () => call('DELETE', col()),
    /** The `limit` nearest points to `vector`: [{ id, score, payload }]. */
    query: (vector, { limit, filter }) =>
      call('POST', col('/points/query'), { query: vector, limit, ...(filter ? { filter } : {}), with_payload: ['metadata', 'content'], with_vector: false })
        .then(r => r.points || []),
    scroll: ({ limit = 256, offset, filter, withPayload = true } = {}) =>
      call('POST', col('/points/scroll'), { limit, ...(offset !== undefined ? { offset } : {}), ...(filter ? { filter } : {}), with_payload: withPayload, with_vector: false }),
    upsert: (points) => call('PUT', col('/points?wait=true'), { points }),
    deleteWhere: (filter) => call('POST', col('/points/delete?wait=true'), { filter }),
  };
  return store;
}

/** Every point that matches `filter`, page by page. */
export async function scrollAll(store, filter) {
  const points = [];
  let offset;
  do {
    const res = await store.scroll({ offset, filter });
    points.push(...(res.points || []));
    offset = res.next_page_offset ?? undefined;
  } while (offset !== undefined && offset !== null);
  return points;
}

/**
 * A search function: query text -> the `k` nearest chunk texts.
 * @param {{ store: object, embedder: object, k?: number, filter?: object }} opts
 */
export const searcher = ({ store, embedder, k = 4, filter }) => async (query) =>
  (await store.query(await embedder.embedQuery(query), { limit: k, filter })).map(p => p.payload?.content);

/**
 * Create the collection when it does not exist yet, sized by embedding one word.
 * Returns true when it had to be created.
 */
export async function ensureCollection({ store, embedder }) {
  if (await store.exists()) return false;
  await store.create((await embedder.embedQuery('test')).length);
  return true;
}

// ---- Ingest ------------------------------------------------------------------

/**
 * Splits, embeds and writes documents: each chunk is a point with a random id
 * and payload { content, metadata }.
 * @param {{ store: object, embedder: object, chunkSize?: number, chunkOverlap?: number, warn?: (m: string) => void }} opts
 */
export function createIngestStore({ store, embedder, chunkSize, chunkOverlap, warn }) {
  return {
    exists: () => store.exists(),
    deleteWhere: (filter) => store.deleteWhere(filter),
    scroll: ({ limit, offset, filter, with_payload: withPayload = true } = {}) => store.scroll({ limit, offset, filter, withPayload }),
    split: async (text, metadata) => createDocuments(text, metadata, { chunkSize, chunkOverlap, ...(warn ? { warn } : {}) }),
    async add(docs) {
      if (!docs.length) return;
      const vectors = await embedder.embedDocuments(docs.map(d => d.pageContent));
      if (!(await store.exists())) await store.create(vectors[0].length);
      await store.upsert(docs.map((d, i) => ({ id: randomUUID(), vector: vectors[i], payload: { content: d.pageContent, metadata: d.metadata } })));
    },
    drop: () => store.drop(),
  };
}
