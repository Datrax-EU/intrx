// An agent with one tool, against any OpenAI-compatible server.
//
//   BASE_URL=https://api.openai.com/v1 API_KEY=sk-... MODEL=gpt-4o-mini node examples/basic.mjs
//   BASE_URL=http://localhost:8000/v1 MODEL=Qwen/Qwen3-8B node examples/basic.mjs     (vLLM)
import { createAgent, createModel } from '@datrax-eu/intrx';

const model = createModel({
  provider: 'openai',
  baseUrl: process.env.BASE_URL || 'http://localhost:8000/v1',
  apiKey: process.env.API_KEY,
  model: process.env.MODEL || 'Qwen/Qwen3-8B',
  temperature: 0.2,
});

const weather = {
  name: 'get_weather',
  description: 'The current weather in a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string', minLength: 1, description: 'City name, e.g. Bucharest' } },
    required: ['city'],
  },
  async run({ city }) {
    return `${city}: 14 °C, light rain`;
  },
};

const agent = createAgent({ model, system: 'You are a concise assistant. Use your tools when they help.', tools: [weather] });

const result = await agent.run('Do I need an umbrella in Bucharest today?');
console.log(result.output);
for (const s of result.steps) console.log(`  ${s.tool}(${JSON.stringify(s.args)}) -> ${s.status}: ${s.observation}`);
