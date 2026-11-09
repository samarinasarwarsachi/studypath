// Run with: npm test
// Covers Markdown pre-processing only;
// KaTeX output itself comes from remark-math / rehype-katex.
import { test, expect } from 'vitest';
import { prepareMarkdown as p } from '../src/markdown';

test('inline and display math delimiters are left for remark-math', () => {
  expect(p('Energy is $E=mc^2$.')).toBe('Energy is $E=mc^2$.');
  expect(p('$$\\int_0^1 x\\,dx$$')).toBe('$$\\int_0^1 x\\,dx$$');
});

test('\\( \\) and \\[ \\] are converted', () => {
  expect(p('Let \\(x^2\\) be')).toBe('Let $x^2$ be');
  expect(p('\\[a+b\\]')).toMatch(/\$\$\na\+b\n\$\$/);
});

test('ordinary dollar amounts are escaped', () => {
  expect(p('It costs $5 and $10.')).toBe('It costs \\$5 and \\$10.');
  expect(p('Total: $1,200.50')).toBe('Total: \\$1,200.50');
  expect(p('about $3k (roughly)')).toBe('about \\$3k (roughly)');
});

test('a formula that starts with a digit is not mistaken for money', () => {
  expect(p('so $2x+1$ here')).toBe('so $2x+1$ here');
  expect(p('$5$ is prime')).toBe('$5$ is prime');
});

test('code blocks and inline code are untouched', () => {
  const fenced = 'Text $5\n```js\nconst s = `$5 and \\(x\\)`;\n```\nafter $7';

  expect(p(fenced)).toBe(
    'Text \\$5\n```js\nconst s = `$5 and \\(x\\)`;\n```\nafter \\$7',
  );

  expect(p('use `echo $5` now, $6')).toBe(
    'use `echo $5` now, \\$6',
  );
});

test('already-escaped dollars stay as they are; empty input is safe', () => {
  expect(p('pay \\$5')).toBe('pay \\$5');
  expect(p('')).toBe('');
  expect(p(undefined as any)).toBe('');
});