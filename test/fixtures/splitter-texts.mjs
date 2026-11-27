// The texts the splitter is checked on (test/splitter.test.mjs), shared with
// scripts/gen-splitter-fixtures.mjs, which records LangChain's chunks of them.
const lorem = (n, seed = 1) => {
  const words = ['agent', 'tool', 'model', 'call', 'result', 'plan', 'check', 'note', 'pause', 'run', 'step', 'reply', 'schema', 'store'];
  let x = seed;
  return Array.from({ length: n }, () => { x = (x * 1103515245 + 12345) % 2147483648; return words[x % words.length]; }).join(' ');
};
const doc = Array.from({ length: 20 }, (_, i) =>
  `## Section ${i}\n\n${lorem(20 + (i * 13) % 90, i + 1)}.\n${i % 4 === 0 ? `\n- item one\n- item two ${lorem(8, i)}\n` : ''}\n${lorem(5 + (i * 7) % 40, i + 99)}.`).join('\n\n');

export const TEXTS = {
  empty: '',
  short: 'one line',
  'no breaks': 'x'.repeat(2500),
  'one long word among words': `start ${'y'.repeat(1500)} end of it`,
  'blank lines only': '\n\n\n\n',
  mixed: Array.from({ length: 25 }, (_, i) => `Paragraph ${i}.\n${'word '.repeat(i * 7)}\n\n`).join(''),
  unicode: 'Ștefan își schimbă parola — „acum”.\n\n'.repeat(60),
  'separator at edges': '\n\nA\n\nB\n\n' + 'C '.repeat(700) + '\n\n',
  'markdown document': doc,
};

export const OPTS = [{ chunkSize: 1200, chunkOverlap: 200 }, { chunkSize: 300, chunkOverlap: 50 }, { chunkSize: 1000, chunkOverlap: 0 }];
