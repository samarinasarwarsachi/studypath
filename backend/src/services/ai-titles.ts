const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' }); // keeps Bangla conjuncts intact
const PERSONAL = /[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/\S+|\+?\d[\d\s-]{7,}/; // e-mail, URL, phone number
const GENERIC = /^(title|untitled|new chat|new conversation|conversation|chat|study chat)$/i;
const MAX_TITLE = 60;
const TITLE_HEAD_MAX = 160;

export function clipTitle(text: string, max = MAX_TITLE): string {
  const graphemes = [...segmenter.segment(text)].map(s => s.segment);
  if (graphemes.length <= max) return text;
  const cut = graphemes.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space >= max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, '')}…`;
}

/** Clean a model-written title. Returns null if unusable (empty, generic, or contains personal details). */
export function sanitizeTitle(raw: string): string | null {
  const t = String(raw ?? '')
    .replace(/[`*_#>\[\]]/g, '').replace(/^["'“‘]+|["'”’]+$/g, '').replace(/\s+/g, ' ').trim()
    .replace(/[.:;,!?\-–—।]+$/, '').trim();
  if (!t || GENERIC.test(t) || PERSONAL.test(t)) return null;
  return clipTitle(t);
}

const LEAD = /^(please|pls|hey|hi|hello|can you|could you|would you|help me( with| to)?|i need help with|i want to (know|learn)( about)?|explain( to me)?|tell me about|what('s| is| are)|how (do|can) i|how to)\b[\s,:-]*/i;

/** Local fallback: first meaningful sentence, filler removed, code/URLs dropped, ~48 characters. */
export function fallbackTitle(question: string): string {
  let s = String(question ?? '')
    .replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#*_>~\[\]()$\\]/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 2; i++) s = s.replace(LEAD, '').trim();
  s = (s.split(/[.?!।\n]/)[0] ?? '').trim();
  if (!s || PERSONAL.test(s)) return /```/.test(question) ? 'Code question' : 'Study chat';
  s = s.charAt(0).toUpperCase() + s.slice(1);
  return clipTitle(s, 48);
}

/** Pulls a leading "TITLE: ..." line out of a streamed answer. */
export function createTitleStripper(emit: (text: string) => void) {
  let head = '', decided = false, title: string | null = null, body = '', trimming = false;
  const out = (t: string) => {
    if (trimming) { t = t.replace(/^\s+/, ''); if (!t) return; trimming = false; } // blank line may arrive in a later chunk
    if (t) { body += t; emit(t); }
  };
  const decide = (final: boolean) => {
    const nl = head.indexOf('\n');
    if (nl < 0 && !final && head.length < TITLE_HEAD_MAX) return;
    decided = true;
    const line = nl < 0 ? head : head.slice(0, nl);
    const m = /^\s*\**TITLE\**\s*:\**\s*(.*)$/i.exec(line);
    if (m) { title = sanitizeTitle(m[1]); trimming = true; out(nl < 0 ? '' : head.slice(nl + 1)); }
    else out(head);
    head = '';
  };
  return {
    push(chunk: string) { if (decided) out(chunk); else { head += chunk; decide(false); } },
    end() { if (!decided) decide(true); },
    get title() { return title; },
    get body() { return body; },
  };
}