# IntrX design notes

IntrX replaced LangChain.js in a production agent. These notes record what it
does differently from LangChain's `AgentExecutor` and chat models, and why.

## The loop

```
transcript = [system, ...history, input]
for step in 1..maxSteps:
  hold({ kind: 'model' })                   // pause point
  show the model the notes given at a resume, if any
  reply = model.complete(transcript, { tools: offered(), signal })
  if no tool calls: return { output: reply.text, steps }
  transcript.push(assistant(reply))         // the tool calls exactly as the model sent them
  for each call, in order:
    hold({ kind: 'tool', call })            // pause point; a note here means: do not run
    result = run(call)                      // bad JSON / unknown tool / bad args -> "Error: …", nothing runs
    steps.push(...); transcript.push(toolResult(call, result))
return { output: texts.stepLimit, steps, stopped: 'max-steps' }
```

## Behaviour, compared with LangChain.js 0.3

| | IntrX | LangChain 0.3 |
|---|---|---|
| Tool schemas | as declared: enum, lengths, integer, items, nested objects; `$ref`s resolved (`schemaMode: 'simplified'` gives LangChain's shape) | reduced to five types and descriptions |
| Model retries | network error, body not JSON, 408/429/5xx/529: two retries after 1 s and 3 s; never after an abort, never on other 4xx | six attempts, exponential backoff |
| Arguments that are not JSON | a tool result says so; the call stays in the transcript as the model wrote it | an exception step named `_Exception` |
| Unknown tool | a tool result says so, and names the tool-search tool when one is offered | a generic "not a valid tool" reply |
| Abort | cancels the model or tool call in flight; nothing new starts | the Anthropic client kept running after an abort |
| Anthropic transport | one request, no streaming | streaming |
| Request fields and headers | only what is set: no `n: 1`, no `stream`, no SDK headers, no placeholder `Authorization` | SDK defaults |
| Vector store round trips | the collection is checked when asked, and before a write that may create it | before every search and write |
| Several tool calls in one reply | one after another, in order (`parallel: true` for all at once) | all at once |

**Why one after another.** Checks that run before a tool call (a policy check,
a duplicate check, a human approval) assume they see the world after the
previous call. Run in parallel, a call that needs a group cannot see the call
that creates it, and a pause has no clear "next" call to hold.

**Why errors become tool results.** A model that sends a bad call can almost
always correct itself if it is told what was wrong. Failing the run, or hiding
the call, throws that chance away.

**Why the exact request matters.** When the model calls are recorded to fine-tune
a model, the recording should hold exactly what was sent: no fields an SDK added,
and the tool call arguments as the model wrote them.

## Pause

A run can be held at two kinds of point: before a model call and before a tool
call. A call already running always finishes; a pause takes effect at the next
hold point, so the run is `pausing` until it gets there, then `paused`.

| Action | Effect |
|---|---|
| Pause | the run holds at its next hold point |
| Resume | it continues exactly where it stopped; a held tool call runs |
| Resume with a note | a held tool call does **not** run (its result says so); the note is added as a message; the model decides again |
| Stop | nothing more runs; the hold throws `RunStopped` with who stopped it and what was held |
| Expiry | a pause that nobody resolves within `pauseMaxMs` ends as a stop |

While a run is paused its deadline clock stops. A run never resumes on its own.

A tool can take part too: if a check inside a tool holds and is resumed with a
note, the tool returns `texts.heldNotRun`, and the loop treats that call, and the
rest of the reply, as held.

Limits: holding happens only between calls, never inside a long tool call. With
`parallel: true` there is one hold point for the whole reply.

## The splitter

`splitText` and `createDocuments` are a port of LangChain's
`RecursiveCharacterTextSplitter` (0.1) with its defaults. They must produce the
same chunks, `loc.lines` included, so that a knowledge base filled by either
looks the same to a retriever. `test/splitter.test.mjs` checks this against
chunks LangChain produced (`scripts/gen-splitter-fixtures.mjs`).
