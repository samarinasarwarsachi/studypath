/**
 * Prepares assistant Markdown for remark-math / rehype-katex without touching code.
 *  - \( ... \) and \[ ... \] (what many models emit) become $ ... $ and $$ ... $$.
 *  - A "$" that is clearly money ("$5", "$1,200.50") is escaped so "costs $5 and $10" is not parsed as a formula.
 * Fenced code blocks and inline code are left exactly as they are.
 */
const CODE = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)|`+[^`\n][^\n]*?`+/g;

// "$" + digits, optionally followed by a non-math boundary. "$5$" (a formula) and "$5x$" are not matched.
const CURRENCY = /(?<!\\)\$(?=\d[\d,]*(?:\.\d+)?(?:\s*(?:USD|BDT|EUR|GBP|dollars?|cents?|[kKmMbB]\b))?(?=$|[\s.,;:!?)\]"'’]))(?![\d,.]*\$)/g;

function convert(segment: string): string {
  return segment
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body) => `\n$$\n${body.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body) => `$${body.trim()}$`)
    .replace(CURRENCY, '\\$');
}

export function prepareMarkdown(source: string): string {
  const text = String(source ?? '');
  let out = '', last = 0;
  for (const m of text.matchAll(CODE)) {
    const start = m.index ?? 0;
    out += convert(text.slice(last, start)) + m[0];
    last = start + m[0].length;
  }
  return out + convert(text.slice(last));
}