// IntrX: a small agent harness with no dependencies. Model clients for
// OpenAI-compatible servers, Anthropic and Ollama; an agent loop that runs tool
// calls in order and lets a run be paused, resumed with a note, or stopped; and
// retrieval helpers for Ollama embeddings and Qdrant.

export { system, user, assistant, toolResult, textOf, parseArgs } from './messages.js';
export { renderSchema, fullSchema, simplifiedSchema, checkArgs, describeIssues, listFromString } from './schema.js';
export { runLoop, DEFAULT_TEXTS } from './loop.js';
export { createAgent } from './agent.js';
export { createModel, instrument } from './model.js';
export { openaiClient } from './providers/openai.js';
export { anthropicClient } from './providers/anthropic.js';
export { ollamaClient } from './providers/ollama.js';
export { createRunRegistry, RunStopped, isRunStopped, newRunId } from './runs.js';
export { postJson, configureHttp, httpDefaults, HttpError, VERSION } from './http.js';
export { ollamaEmbedder, qdrantStore, scrollAll, searcher, ensureCollection, createIngestStore } from './rag.js';
export { splitText, createDocuments } from './splitter.js';
