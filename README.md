# IntrX

A small agent harness for Node.js, with no dependencies.

- **Model clients** for any OpenAI-compatible server (OpenAI, vLLM, llama.cpp, LM Studio…), the Anthropic Messages API and Ollama. Plain `fetch`, one request shape you can read, no SDKs.
- **An agent loop** that runs a model's tool calls one after another, in order, and answers bad tool calls as tool results the model can recover from, instead of failing the run.
- **Pause, resume with a note, and stop.** A person can hold a run before its next model or tool call, see what it is about to do, and let it continue, add a note that changes its plan, or stop it.
- **Retrieval helpers**: Ollama embeddings, a Qdrant store over REST, and a text splitter that cuts documents into exactly the same chunks as LangChain's `RecursiveCharacterTextSplitter`.

IntrX began as the replacement for LangChain.js inside a production IT-support agent and has run there since October 2026. It is deliberately small: about 1,400 lines, comments included, that you can read in an afternoon.

## Install

```sh
npm install @datrax-eu/intrx
```

Node.js 20.3 or later. ES modules only.

## Quick start

```js
import { createAgent, createModel } from '@datrax-eu/intrx';

const model = createModel({
  provider: 'openai',                       // any OpenAI-compatible server
  baseUrl: 'http://localhost:8000/v1',      // e.g. vLLM
  model: 'Qwen/Qwen3-8B',
});

const weather = {
  name: 'get_weather',
  description: 'The current weather in a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string', minLength: 1 } },
    required: ['city'],
  },
  async run({ city }) {
    return `${city}: 14 °C, light rain`;
  },
};

const agent = createAgent({ model, system: 'You are a concise assistant.', tools: [weather] });
const { output, steps } = await agent.run('Do I need an umbrella in Bucharest?');
```

`steps` lists every tool call: `{ tool, args, callId, status, observation }`, where `status` is `ok`, `invalid-args`, `unknown-tool` or `held`.

More in [`examples/`](examples/): `basic.mjs`, and `pause.mjs` for the pause flow.

## Tools

A tool is a plain object:

| Field | |
|---|---|
| `name`, `description` | shown to the model |
| `inputSchema` | JSON Schema of the arguments (`type: 'object'`) |
| `run(args, { signal })` | does the work; its return value, as a string, is what the model reads |
| `invalidArgs(issues, args)` | optional: your own text when the arguments fail the schema |

Before `run` is called, the arguments are checked against the schema the model was shown: types, `required`, `enum`, lengths, ranges, nested objects and items. A list sent as one string (`"A, B"` or `'["A","B"]'`) is repaired into an array, and unknown top-level keys are dropped. When the check fails, nothing runs and the model gets a message saying what was wrong, worded like zod 3 (`upn: Expected string, received number`).

## The loop

```js
import { runLoop } from '@datrax-eu/intrx';

const { output, steps, stopped } = await runLoop({
  model,
  messages,            // [system, ...history, user]
  tools,               // every tool that may run (array or Map)
  offered,             // optional () => the tools shown this step
  maxSteps: 15,
  signal,              // AbortSignal: cancels the model or tool call in flight
});
```

What it does, and why:

- **Tool calls run one after another**, in the order the model wrote them. A check before a call sees what the call before it did, and a pause has a clear "next call". `parallel: true` runs a reply's calls at once.
- **Arguments that are not JSON**, a **tool that does not exist** and **arguments that fail the schema** become an ordinary tool result (`Error: … Nothing was run.`). The model reads it and can correct itself; the run goes on.
- **The tool call goes back to the model exactly as the model wrote it**, invalid JSON included, so the transcript matches what it said.
- **`offered()` is asked at every step**, so a tool a search tool adds mid-run is offered from the next step. `searchTool: 'find_tools'` makes the unknown-tool answer point to such a tool.
- **The step limit** ends the run with `stopped: 'max-steps'`.
- **Every text the model sees from the loop can be replaced** (`texts`; defaults in `DEFAULT_TEXTS`), for a deployment whose model was tuned on its own wording.
- **Schemas** are shown as declared (`schemaMode: 'full'`, `$ref`s resolved) or reduced to types and descriptions (`'simplified'`, the shape LangChain.js 0.3 sent).
- `onToolResult({ step, call, status, observation })` is called after every call, for logging or metrics.

## Pause, resume with a note, stop

```js
import { createRunRegistry, runLoop } from '@datrax-eu/intrx';

const runs = createRunRegistry();
const run = runs.startRun({ sessionId, deadlineMs: 180_000, onDeadline: () => controller.abort(), signal: controller.signal });
try {
  await runLoop({ model, messages, tools, signal: controller.signal, ...runs.loopHooks(run) });
} finally {
  runs.endRun(run);
}

// From your own API or UI:
runs.listRuns();                                            // what is running, what is held
runs.pauseRuns({ run: id, by: 'ana', reason: 'checking' }); // or { flow } for every run of a flow
runs.resumeRun({ run: id, by: 'ana' });                     // continue as planned
runs.resumeRun({ run: id, by: 'ana', note: 'Use group B instead.' });
runs.stopRun({ run: id, by: 'ana' });                       // the run ends with RunStopped
```

- A pause holds the run at its **next hold point**, before a model call or a tool call. A call already running finishes first.
- `listRuns()` shows the held tool call with its arguments; arguments whose name looks secret (`password`, `token`, `key`…) are masked.
- **Resume with a note**: the held call does **not** run. Its result tells the model it was not run, the note is added as a message, and the model decides again.
- **Stop**: the hold throws `RunStopped` (`isRunStopped(e)`), carrying who stopped it and what was held.
- While paused, the run's deadline clock stops. A pause nobody resolves ends as a stop after `pauseMaxMs` (10 minutes). If the caller aborts, the hold ends at once.
- `flowOf(sessionId)` groups runs (all turns of one ticket, say) so they can be paused together.

## Models

```js
createModel({ provider: 'openai', baseUrl, apiKey, model, temperature, maxTokens, extra });
createModel({ provider: 'anthropic', apiKey, model, temperature, maxTokens, thinking, cacheTtl, betas });
createModel({ provider: 'ollama', baseUrl, model, temperature, maxTokens, numCtx, keepAlive, think });
```

Each returns `{ provider, model, complete(messages, { tools, signal, headers }) }`, which resolves to `{ text, toolCalls, finish, reasoning?, usage? }`.

- **openai**: `extra` adds server-specific body fields (vLLM's `chat_template_kwargs`, say), and may be a function called per request. No `Authorization` header is sent without an `apiKey`.
- **anthropic**: a system message created with `system(text, { cache: true })` (or a lifetime such as `'1h'`) and the last tool are marked for the prompt cache. Requests are not streamed.
- **ollama**: uses the native `/api/chat` endpoint, because only that one takes `num_ctx`.

Messages are plain objects; `system()`, `user()`, `assistant()` and `toolResult()` build them. User content may be a list of `{ type: 'text' }` and `{ type: 'image_url' }` parts.

`instrument(model, { headers(purpose), onCall(info) })` wraps a client to tag requests (for a recording proxy, say) and to report each call's duration, token counts, retries and errors.

## HTTP behaviour

All model and embedding calls go through `postJson`:

- **Retries**: a network failure, a body that is not JSON, or HTTP 408, 429, 500, 502, 503, 504 or 529 is tried again, by default twice, after 1 s and 3 s. Other 4xx are never retried, and nothing is retried after an abort.
- **A connection that dies halfway through an answer** is a failed attempt, never an empty answer.
- **Timeout**: 600 s per attempt by default.

```js
import { configureHttp } from '@datrax-eu/intrx';
configureHttp({ userAgent: 'my-app/1.0', retries: [1000, 3000], timeoutMs: 120_000, logger: console });
```

Each client also takes `http: { … }` to override these for its own calls. IntrX reads no environment variables; all configuration comes in as options.

## Retrieval

```js
import { ollamaEmbedder, qdrantStore, ensureCollection, searcher, createIngestStore } from '@datrax-eu/intrx';

const embedder = ollamaEmbedder({ url: 'http://localhost:11434', model: 'nomic-embed-text' });
const store = qdrantStore({ url: 'http://localhost:6333', collection: 'docs' });
await ensureCollection({ store, embedder });

const ingest = createIngestStore({ store, embedder, chunkSize: 1200, chunkOverlap: 200 });
await ingest.add(await ingest.split(text, { source: 'handbook.md' }));

const search = searcher({ store, embedder, k: 4 });
const chunks = await search('how do I reset a password?');
```

Points are stored as `{ content, metadata }`, the layout LangChain's `QdrantVectorStore` uses, so a collection written by one can be read by the other. Turn `search` into a tool with a few lines of your own; how you describe it to the model is up to you.

## Design notes

[`docs/design.md`](docs/design.md) explains the choices in more detail.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dorian-Catalin Badirca.
