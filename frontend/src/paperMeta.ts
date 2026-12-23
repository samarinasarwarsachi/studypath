// PATH: StudyPath/frontend/src/paperMeta.ts  (new file)
import * as pdfjs from 'pdfjs-dist';

/* Reads a research paper PDF in the browser and guesses its title, authors, year and whether it is a journal or a conference paper.
   Nothing is uploaded here. The guesses fill the form and the user can still correct them. */

export type PaperGuess = { title: string; author: string; year: number | null; venueType: 'Journal' | 'Conference' | ''; doi: string | null };

type Line = { text: string; size: number; y: number };

const thisYear = new Date().getFullYear();
let workerReady = false;
const ensureWorker = () => {
  if (workerReady) return;
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  workerReady = true;
};

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const JUNK_TITLE = /^(untitled|microsoft word|document\d*|paper|manuscript|slide|\s*)$|\.(pdf|docx?|tex)$/i;
const AFFILIATION = /(universit|institut|department|dept\.|school of|college|laborator|faculty|corporation|research center|centre|@|\bgmbh\b|\binc\.?\b|\bltd\b|\bcorp\b|\bemail\b|\bgoogle\b|\bmicrosoft\b|\bopenai\b|\bdeepmind\b|\bmeta ai\b)/i;
const STOP_AFTER_AUTHORS = /^(abstract|keywords?|index terms|introduction|1\.?\s+introduction|summary)\b/i;

/** Text of the first pages, grouped into lines with their biggest font size. */
async function readLines(doc: pdfjs.PDFDocumentProxy, pageNo: number): Promise<Line[]> {
  const page = await doc.getPage(pageNo);
  const content = await page.getTextContent();
  const rows = new Map<number, { parts: { x: number; s: string }[]; size: number }>();
  for (const item of content.items as any[]) {
    const s = String(item.str ?? '');
    if (!s.trim()) continue;
    const size = Math.abs(item.transform?.[3] ?? item.height ?? 0);
    const y = Math.round((item.transform?.[5] ?? 0) / 2) * 2; // items on the same baseline (±1pt) share a row
    const row = rows.get(y) ?? { parts: [], size: 0 };
    row.parts.push({ x: item.transform?.[4] ?? 0, s });
    row.size = Math.max(row.size, size);
    rows.set(y, row);
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0]) // PDF y grows upwards: highest row first = top of the page
    .map(([y, r]) => ({ y, size: Math.round(r.size * 10) / 10, text: clean(r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(' ')) }))
    .filter(l => l.text);
}

/* Words that start a label line on a cover page ("Submitted By", "Roll No", "Course Code"...): never part of a title. */
const LABEL_LINE = /^(submitted|prepared|presented|supervised|written|approved|submission)\b|^(by|to|author|authors|name|names|roll|student|id|reg|registration|session|batch|section|semester|date|course|instructor|teacher|lecturer|professor|supervisor|abstract|contents|table of contents|declaration|acknowledg)/i;
const INSTITUTION_LINE = /^(university|department|dept|faculty|school|institute|college|ministry|government|national|republic)\b|\b(university|department|faculty|institute) of\b/i;
const COURSE_LINE = /\b[A-Z]{2,4}\s?-?\d{3,4}\b|^assignment\s*(no\.?)?\s*\d*$|^(lab|laboratory)\s+(report|assignment)/i;
/** "Topic: ...", "Title: ...", "Project Title - ...", "Report on: ...": the writer says outright what the document is about. */
const TITLE_LABEL = /^(?:(?:project|paper|report|thesis|assignment|research|lab)\s+)?(?:title|topic|subject)\s*[:\-–—]\s*(.*)$/i;

/** Lines that continue the same block of text: similar font size and no big gap above. */
function continueBlock(lines: Line[], start: number, maxExtra: number): number {
  let last = start;
  for (let i = start + 1; i < lines.length && i <= start + maxExtra; i++) {
    const t = lines[i].text;
    if (LABEL_LINE.test(t) || INSTITUTION_LINE.test(t) || TITLE_LABEL.test(t)) break;
    if (Math.abs(lines[i].size - lines[start].size) > 1.5) break;
    if (lines[last].y - lines[i].y > lines[start].size * 2.2) break;
    last = i;
  }
  return last;
}

/** 1) a line labelled "Topic:" / "Title:" (cover pages); 2) otherwise the biggest-font text that is not a label, institution or course code. */
function titleFrom(lines: Line[]): { title: string; endIndex: number } {
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const m = TITLE_LABEL.exec(lines[i].text);
    if (!m) continue;
    let start = i, first = clean(m[1]);
    if (!first && i + 1 < lines.length) { start = i + 1; first = lines[start].text; } // the topic starts on the next line
    if (!first) continue;
    const last = continueBlock(lines, start, 3);
    const parts = [first, ...lines.slice(start + 1, last + 1).map(l => l.text)];
    return { title: clean(parts.join(' ')).slice(0, 300), endIndex: last };
  }
  const body = lines.filter(l => l.text.length > 3 && !LABEL_LINE.test(l.text) && !INSTITUTION_LINE.test(l.text) && !COURSE_LINE.test(l.text)
    && !/^(arxiv|preprint|proceedings|journal|vol\.|volume|©|copyright|https?:)/i.test(l.text));
  if (!body.length) return { title: '', endIndex: -1 };
  const top = Math.max(...body.slice(0, 15).map(l => l.size));
  const firstLine = body.find(l => l.size >= top - 0.6)!;
  const first = lines.indexOf(firstLine);
  const last = continueBlock(lines, first, 4);
  return { title: clean(lines.slice(first, last + 1).map(l => l.text).join(' ')).slice(0, 300), endIndex: last };
}

/** Cover pages: names listed under "Submitted By", "Prepared by", "Author(s):" until a Roll / ID / "Submitted To" line. */
function authorsFromLabel(lines: Line[]): string {
  const at = lines.findIndex((l, i) => i < 60 && /^((submitted|prepared|presented|written)\s+by|authors?|name)\s*:?\s*(.*)$/i.test(l.text));
  if (at < 0) return '';
  const names: string[] = [];
  const same = clean(lines[at].text.replace(/^((submitted|prepared|presented|written)\s+by|authors?|name)\s*:?\s*/i, ''));
  const candidates = [same, ...lines.slice(at + 1, at + 8).map(l => l.text)].filter(Boolean);
  for (const raw of candidates) {
    if (/^(roll|id|student|reg|session|batch|section|submitted\s+to|supervis|date|department|university|course|email|semester)/i.test(raw)) break;
    const name = clean(raw.replace(/[,(\-–]?\s*(roll|id|reg)\b.*$/i, '').replace(/[*†‡§¶∗\d]+/g, ' '));
    if (/^[\p{L}][\p{L}.'’\- ]{2,}$/u.test(name) && name.split(' ').length >= 2 && name.split(' ').length <= 5) names.push(name);
    else if (names.length) break;
  }
  return [...new Set(names)].join('; ');
}

/** Research papers: author names are the lines right under the title, before the abstract, and they do not look like affiliations. */
function authorsFrom(lines: Line[], from: number): string {
  if (from < 0) return '';
  const names: string[] = [];
  for (let i = from + 1; i < Math.min(lines.length, from + 8); i++) {
    const t = lines[i].text;
    if (STOP_AFTER_AUTHORS.test(t)) break;
    if (AFFILIATION.test(t) || LABEL_LINE.test(t) || /\d{3,}/.test(t) || t.length > 140) continue;
    const parts = t.replace(/[*†‡§¶∗\d]+/g, ' ').split(/\s*(?:,|;|\band\b|&|·|\|)\s*/i).map(clean)
      .filter(p => /^[\p{L}][\p{L}.'’\- ]{2,}$/u.test(p) && p.split(' ').length >= 2 && p.split(' ').length <= 5);
    if (!parts.length) { if (names.length) break; continue; }
    names.push(...parts);
    if (names.length >= 12) break;
  }
  return [...new Set(names)].join('; ');
}

function yearFrom(text: string, meta: string | undefined): number | null {
  const found: { year: number; near: boolean }[] = [];
  const re = /\b(19[5-9]\d|20\d{2})\b/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const year = +m[1];
    if (year > thisYear + 1) continue;
    const before = text.slice(Math.max(0, m.index - 120), m.index).toLowerCase();
    found.push({ year, near: /(published|accepted|received|copyright|©|arxiv|proceedings|conference|journal|vol\.|volume|issue|presented|available online)/.test(before) });
  }
  const near = found.filter(f => f.near).map(f => f.year);
  if (near.length) return Math.max(...near); // a year printed beside "Proceedings", "Published", "©"...
  if (found.length) return Math.max(...found.map(f => f.year)); // otherwise the latest year printed on the first pages
  const created = Number(/^D:(\d{4})/.exec(meta ?? '')?.[1]); // last resort: the year the PDF file was made
  return created >= 1950 && created <= thisYear ? created : null;
}

const venueFrom = (text: string): PaperGuess['venueType'] =>
  /(proceedings|conference|symposium|workshop|congress)/i.test(text) ? 'Conference'
    : /\b(journal|transactions on)\b/i.test(text) ? 'Journal' : '';

/** Best-effort. Never throws for a normal "could not read it" case: returns empty guesses so the user can type. */
const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+\b/ig;
const doiFrom = (text: string): string | null => {
  const match = text.match(DOI_PATTERN)?.[0];
  return match ? match.replace(/[.,;]+$/, '') : null;
};

export async function guessPaper(file: File): Promise<PaperGuess> {
  const empty: PaperGuess = { title: '', author: '', year: null, venueType: '', doi: null };
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return empty;
  ensureWorker();
  let doc: pdfjs.PDFDocumentProxy | undefined;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const lines = await readLines(doc, 1);
    const second = doc.numPages > 1 ? await readLines(doc, 2) : [];
    const meta: any = await doc.getMetadata().catch((): null => null);
    const info = meta?.info ?? {};

    let { title, endIndex } = titleFrom(lines);
    if (title.length < 8 && info.Title && !JUNK_TITLE.test(clean(String(info.Title)))) title = clean(String(info.Title)).slice(0, 300);
    if (!title) title = clean(file.name.replace(/\.[^./\\]+$/, '').replace(/[_]+/g, ' ')).slice(0, 300);

    let author = authorsFromLabel(lines) || authorsFrom(lines, endIndex);
    if (!author && info.Author && !JUNK_TITLE.test(clean(String(info.Author)))) author = clean(String(info.Author)).replace(/\s*[,;]\s*/g, '; ');

    const firstPageText = lines.map(l => l.text).join(' ');
    const secondPageText = second.map(l => l.text).join(' ');
    const year = yearFrom(firstPageText + ' ' + secondPageText.slice(0, 1500), info.CreationDate);
    return {
      title,
      author,
      year,
      venueType: venueFrom(firstPageText.slice(0, 1500)),
      doi: doiFrom([firstPageText, secondPageText].join(' ')),
    };
  } catch {
    return empty;
  } finally {
    void doc?.destroy();
  }
}