import { describe, expect, it } from 'vitest';
import { apa, bibtex, bibtexAll, cleanDoi, isConference, normalizeDoi, parseName, plainText, splitAuthors } from './citation';

const paper = { title: 'Attention Is All You Need.', author: 'Vaswani, A.; Shazeer, N.', year: 2017, publication_name: 'NeurIPS', doi: '10.5555/3295222.3295349' };

describe('cleanDoi', () => {
  it('accepts plain, doi: and URL forms', () => {
    expect(cleanDoi('10.1145/3292500.3330701')).toBe('10.1145/3292500.3330701');
    expect(cleanDoi('doi: 10.1145/3292500.3330701')).toBe('10.1145/3292500.3330701');
    expect(cleanDoi('https://doi.org/10.1145/3292500.3330701')).toBe('10.1145/3292500.3330701');
  });
  it('rejects things that are not DOIs', () => {
    expect(cleanDoi('hello')).toBeNull();
    expect(cleanDoi('')).toBeNull();
  });
});

describe('normalizeDoi (real or dummy)', () => {
  it('accepts real and dummy DOIs and strips prefixes', () => {
    expect(normalizeDoi('10.1145/3292500.3330701')).toBe('10.1145/3292500.3330701');
    expect(normalizeDoi('https://doi.org/10.1145/x')).toBe('10.1145/x');
    expect(normalizeDoi('DUMMY-001')).toBe('DUMMY-001');
    expect(normalizeDoi('12345')).toBe('12345');
  });
  it('rejects empty, too short and spaced values', () => {
    expect(normalizeDoi('')).toBeNull();
    expect(normalizeDoi('ab')).toBeNull();
    expect(normalizeDoi('not a doi')).toBeNull();
  });
  it('APA shows a dummy DOI as text, not as a link', () => {
    expect(apa({ ...paper, doi: 'DUMMY-001' })).toContain('DOI: DUMMY-001');
    expect(apa({ ...paper, doi: 'DUMMY-001' })).not.toContain('doi.org');
  });
});

describe('splitAuthors / parseName', () => {
  it('splits on semicolons and keeps "Surname, I." together', () => {
    expect(splitAuthors('Vaswani, A.; Shazeer, N.')).toEqual(['Vaswani, A.', 'Shazeer, N.']);
    expect(splitAuthors('Vaswani, A.')).toEqual(['Vaswani, A.']);
  });
  it('splits "A and B" and comma-separated full names', () => {
    expect(splitAuthors('Ashish Vaswani and Noam Shazeer')).toEqual(['Ashish Vaswani', 'Noam Shazeer']);
    expect(splitAuthors('Ashish Vaswani, Noam Shazeer')).toEqual(['Ashish Vaswani', 'Noam Shazeer']);
  });
  it('turns names into surname + initials', () => {
    expect(parseName('Ashish Vaswani')).toEqual({ last: 'Vaswani', initials: 'A.' });
    expect(parseName('Vaswani, Ashish')).toEqual({ last: 'Vaswani', initials: 'A.' });
    expect(parseName('Jean-Paul Sartre')).toEqual({ last: 'Sartre', initials: 'J. P.' });
  });
  it('does not crash on a trailing hyphen or an empty first name', () => {
    expect(() => parseName('Jean- Sartre')).not.toThrow();
    expect(parseName('Smith, ')).toEqual({ last: 'Smith', initials: '' });
  });
});

describe('citations', () => {
  it('formats APA with authors, year, venue and DOI', () => {
    expect(apa(paper)).toBe('Vaswani, A., & Shazeer, N. (2017). Attention Is All You Need. NeurIPS. https://doi.org/10.5555/3295222.3295349');
  });
  it('uses "n.d." when the year is unknown', () => {
    expect(apa({ ...paper, year: null, doi: null, publication_name: null })).toContain('(n.d.)');
  });
  it('formats a conference paper as @inproceedings with booktitle', () => {
    const out = bibtex(paper);
    expect(out.startsWith('@inproceedings{vaswani2017attention,')).toBe(true);
    expect(out).toContain('booktitle = {NeurIPS}');
    expect(out).not.toContain('journal');
  });
  it('formats a journal paper as @article with a stable key', () => {
    const out = bibtex({ ...paper, publication_name: 'Nature' });
    expect(out.startsWith('@article{vaswani2017attention,')).toBe(true);
    expect(out).toContain('journal   = {Nature}');
    expect(out).toContain('author    = {Vaswani, A. and Shazeer, N.}');
    expect(out).toContain('doi       = {10.5555/3295222.3295349}');
  });
  it('keeps every key unique in a bulk export', () => {
    const out = bibtexAll([paper, paper, paper]);
    expect(out).toContain('@inproceedings{vaswani2017attention,');
    expect(out).toContain('@inproceedings{vaswani2017attentiona,');
    expect(out).toContain('@inproceedings{vaswani2017attentionb,');
  });
});

describe('organisation authors, escaping, conference detection', () => {
  it('keeps {World Health Organization} as one name', () => {
    expect(parseName('{World Health Organization}')).toEqual({ last: 'World Health Organization', initials: '' });
    expect(apa({ ...paper, author: '{World Health Organization}', publication_name: null, doi: null })).toBe('World Health Organization (2017). Attention Is All You Need.');
    expect(bibtex({ ...paper, author: '{World Health Organization}' })).toContain('author    = {{World Health Organization}}');
  });
  it('escapes LaTeX special characters', () => {
    expect(bibtex({ ...paper, title: 'A_b {c} ~d' })).toContain('title     = {{A\\_b \\{c\\} \\textasciitilde{}d}}');
  });
  it('recognises conference venues only', () => {
    expect(isConference('Proceedings of the 5th Workshop')).toBe(true);
    expect(isConference('CVPR')).toBe(true);
    expect(isConference('Nature')).toBe(false);
    expect(isConference(null)).toBe(false);
  });
  it('plainText strips Crossref markup and entities', () => {
    expect(plainText('Deep <i>learning</i> &amp; AI&#39;s   future')).toBe("Deep learning & AI's future");
  });
});