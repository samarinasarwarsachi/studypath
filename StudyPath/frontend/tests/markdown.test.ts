// Run with: npm test (Node >= 22.18 runs .ts files directly). Covers the Markdown pre-processing only;
// KaTeX output itself comes from remark-math / rehype-katex and is not exercised here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareMarkdown as p } from '../src/markdown.ts';

test('inline and display math delimiters are left for remark-math', () => {
  assert.equal(p('Energy is $E=mc^2$.'), 'Energy is $E=mc^2$.');
  assert.equal(p('$$\\int_0^1 x\\,dx$$'), '$$\\int_0^1 x\\,dx$$');
});
test('\\( \\) and \\[ \\] are converted', () => {
  assert.equal(p('Let \\(x^2\\) be'), 'Let $x^2$ be');
  assert.match(p('\\[a+b\\]'), /\$\$\na\+b\n\$\$/);
});
test('ordinary dollar amounts are escaped', () => {
  assert.equal(p('It costs $5 and $10.'), 'It costs \\$5 and \\$10.');
  assert.equal(p('Total: $1,200.50'), 'Total: \\$1,200.50');
  assert.equal(p('about $3k (roughly)'), 'about \\$3k (roughly)');
});
test('a formula that starts with a digit is not mistaken for money', () => {
  assert.equal(p('so $2x+1$ here'), 'so $2x+1$ here');
  assert.equal(p('$5$ is prime'), '$5$ is prime');
});
test('code blocks and inline code are untouched', () => {
  const fenced = 'Text $5\n```js\nconst s = `$5 and \\(x\\)`;\n```\nafter $7';
  assert.equal(p(fenced), 'Text \\$5\n```js\nconst s = `$5 and \\(x\\)`;\n```\nafter \\$7');
  assert.equal(p('use `echo $5` now, $6'), 'use `echo $5` now, \\$6');
});
test('already-escaped dollars stay as they are; empty input is safe', () => {
  assert.equal(p('pay \\$5'), 'pay \\$5');
  assert.equal(p(''), '');
  assert.equal(p(undefined as any), '');
});