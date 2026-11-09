/* Pure helpers for the Research hub: DOI cleaning, author parsing, APA / BibTeX citations. */

export type CitePaper = {
  title: string; author: string; year: number | null; publication_name: string | null; doi: string | null;
};

const DOI_RE = /^10\.\d{4,9}\/\S+$/i;

/** "https://doi.org/10.1145/x", "doi:10.1145/x" or "10.1145/x"  ->  "10.1145/x" (null if it is not a DOI). */
export function cleanDoi(raw: string): string | null {
  const s = (raw || '').trim().replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
  return DOI_RE.test(s) ? s : null;
}

/** While the app is being built a dummy DOI (DUMMY-001, 12345...) is fine. Set VITE_DOI_STRICT=1 for real DOIs only. */
const STRICT = (import.meta as any).env?.VITE_DOI_STRICT === '1';

/** Relaxed clean-up: strips doi.org / "doi:" prefixes and accepts any 3-200 character value without spaces. */
export function normalizeDoi(raw: string): string | null {
  const s = (raw || '').trim().replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
  return /^\S{3,200}$/.test(s) ? s : null;
}

/** The DOI the form accepts: real or dummy (relaxed), or real only when VITE_DOI_STRICT=1. */
export const acceptDoi = (raw: string): string | null => (STRICT ? cleanDoi(raw) : normalizeDoi(raw));

/** Authors are typed free-hand. Separators: ";"  " and "  "&"  or commas between "First Last" names. */
export function splitAuthors(raw: string): string[] {
  const text = (raw || '').trim();
  if (!text) return [];
  let parts: string[];
  if (text.includes(';')) parts = text.split(';');
  else if (/\s(and|&)\s/i.test(text)) parts = text.split(/\s*,?\s+(?:and|&)\s+|\s*,\s*(?=[^,]+\s[^,]+(?:,|$))/i);
  else {
    const commaParts = text.split(',').map(p => p.trim()).filter(Boolean);
    // "Vaswani, A." is ONE author (surname, initials); "Ashish Vaswani, Noam Shazeer" is several.
    parts = commaParts.length > 1 && commaParts.every(p => /\s/.test(p) && !/^[A-Z]\.?(\s?[A-Z]\.?)*$/.test(p)) ? commaParts : [text];
  }
  return parts.map(p => p.trim()).filter(Boolean);
}

/** An organisation author is typed inside braces: {World Health Organization}. It is never split into surname + initials. */
const isOrg = (name: string) => /^\{[^{}]+\}$/.test(name.trim());

/** "Ashish Vaswani" -> { last: "Vaswani", initials: "A." } ; "Vaswani, Ashish" -> same. */
export function parseName(name: string): { last: string; initials: string } {
  const n = name.trim().replace(/\s+/g, ' ');
  if (isOrg(n)) return { last: n.slice(1, -1).trim(), initials: '' }; // {World Health Organization} stays one name
  let last: string, firsts: string[];
  if (n.includes(',')) { const [l, ...rest] = n.split(','); last = l.trim(); firsts = rest.join(' ').trim().split(/[\s.]+/).filter(Boolean); }
  else { const w = n.split(' '); last = w.pop() || n; firsts = w.flatMap(x => x.split('-')).filter(Boolean); }
  const initials = firsts.filter(Boolean).map(f => f[0].toUpperCase() + '.').join(' ');
  return { last, initials };
}

const lastFirst = (name: string) => { const { last, initials } = parseName(name); return initials ? `${last}, ${initials}` : last; };

export function apa(p: CitePaper): string {
  const names = splitAuthors(p.author).map(lastFirst);
  const who = names.length === 0 ? '' : names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ', & ' + names[names.length - 1];
  const title = p.title.replace(/[.?!]+$/, '');
  return [
    who ? `${who} ` : '',
    `(${p.year ?? 'n.d.'}). `,
    `${title}.`,
    p.publication_name ? ` ${p.publication_name}.` : '',
    p.doi ? (cleanDoi(p.doi) ? ` https://doi.org/${p.doi}` : ` DOI: ${p.doi}`) : '',
  ].join('');
}

const ascii = (s: string) => s.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').replace(/[^A-Za-z0-9]/g, '');
const ESC: Record<string, string> = { '\\': '\\textbackslash{}', '&': '\\&', '%': '\\%', '$': '\\$', '#': '\\#', '_': '\\_', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
const esc = (s: string) => s.replace(/[\\&%$#_{}~^]/g, c => ESC[c]);

/** Venue names that mean a conference paper (BibTeX @inproceedings + booktitle) rather than a journal article. */
const CONFERENCE_RE = /\b(conference|proceedings|symposium|workshop|congress|conf\.|proc\.)|^(neurips|nips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|naacl|aaai|ijcai|kdd|sigir|sigmod|vldb|chi|uist|www|icse|fse|osdi|sosp|nsdi|sigcomm|icra|iros|interspeech|icassp)\b/i;
export const isConference = (venue: string | null) => !!venue && CONFERENCE_RE.test(venue.trim());

export function bibKey(p: CitePaper): string {
  const first = splitAuthors(p.author)[0];
  const last = first ? ascii(parseName(first).last).toLowerCase() : 'paper';
  const word = ascii((p.title.match(/[A-Za-z0-9]{4,}/) || ['x'])[0]).toLowerCase();
  return `${last || 'paper'}${p.year ?? ''}${word}`;
}

export function bibtex(p: CitePaper): string {
  const conf = isConference(p.publication_name);
  const lines = [`  title     = {{${esc(p.title)}}}`];
  const names = splitAuthors(p.author).map(n => isOrg(n) ? `{${esc(parseName(n).last)}}` : esc(lastFirst(n)));
  if (names.length) lines.push(`  author    = {${names.join(' and ')}}`);
  if (p.year) lines.push(`  year      = {${p.year}}`);
  if (p.publication_name) lines.push(`  ${conf ? 'booktitle' : 'journal  '} = {${esc(p.publication_name)}}`);
  if (p.doi) lines.push(`  doi       = {${p.doi}}`);
  return `@${conf ? 'inproceedings' : 'article'}{${bibKey(p)},\n${lines.join(',\n')}\n}`;
}

/** Whole library as one .bib file; duplicate keys get a/b/c suffixes so every entry stays unique. */
export function bibtexAll(papers: CitePaper[]): string {
  const seen = new Map<string, number>();
  return papers.map(p => {
    const base = bibKey(p), n = seen.get(base) ?? 0; seen.set(base, n + 1);
    const text = bibtex(p);
    return n === 0 ? text : text.replace(`{${base},`, `{${base}${String.fromCharCode(96 + n)},`);
  }).join('\n\n') + '\n';
}

/** Crossref titles carry JATS markup (<i>, <sub>...) and HTML entities: turn them into plain text. */
export function plainText(raw: string): string {
  return String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_m, e: string) => {
      const k = e.toLowerCase();
      if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
      if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'nbsp') return ' ';
      const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Fetch title / authors / year / venue from Crossref (public, CORS-enabled). Throws a readable Error. */
export async function lookupDoi(raw: string): Promise<{ title: string; author: string; year: number | null; publication_name: string; doi: string }> {
  const doi = cleanDoi(raw);
  if (!doi) throw new Error('Auto-fill needs a real DOI such as 10.1145/3292500.3330701. A dummy DOI is fine: just type the details by hand.');
  let res: Response;
  try { res = await fetch('https://api.crossref.org/works/' + doi.split('/').map(encodeURIComponent).join('/')); }
  catch { throw new Error('Could not reach Crossref. Check your connection or fill the details in by hand.'); }
  if (res.status === 404) throw new Error('Crossref does not know this DOI (fine for a dummy one). Type the details by hand.');
  if (!res.ok) throw new Error('Crossref is not available right now');
  const m = (await res.json())?.message ?? {};
  const authors: { given?: string; family?: string; name?: string }[] = Array.isArray(m.author) ? m.author : [];
  const year = m.issued?.['date-parts']?.[0]?.[0] ?? m.published?.['date-parts']?.[0]?.[0] ?? null;
  return {
    doi,
    title: plainText(m.title?.[0] ?? ''),
    author: authors.map(a => a.name ? `{${a.name}}` : [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean).join('; '), // organisations stay in braces
    year: Number.isInteger(year) ? year : null,
    publication_name: plainText(m['container-title']?.[0] ?? m.publisher ?? ''),
  };
}