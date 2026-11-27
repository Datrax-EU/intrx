# Changelog

## 0.1.0 — 2026-11-27

First public release, extracted from the harness of a production support agent.

- Model clients: OpenAI-compatible, Anthropic Messages API, Ollama (`createModel`), and `instrument()` for per-call hooks.
- `runLoop` and `createAgent`: tool calls in order, bad calls answered as tool results, every model-facing text replaceable, full or simplified schemas.
- `createRunRegistry`: pause, resume, resume with a note, stop; deadline clock that stops while paused.
- `postJson` with retries, abort and timeout; `configureHttp` for defaults.
- Retrieval: `ollamaEmbedder`, `qdrantStore`, `searcher`, `ensureCollection`, `createIngestStore`, and a splitter that matches LangChain's.
