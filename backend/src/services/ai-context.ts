const MAX_RELEVANT = 3;
const FALLBACK_COUNT = 5;
const CONFIDENT = 2;

const STOP = new Set(('a an the of and or in on to for with is are was what how why when which who whom explain me my i you we it this that these those please about ' +
  'can could would do does did give show tell help need want like course courses introduction intro basics basic fundamentals principles advanced applied ' +
  'engineering science systems system theory i ii iii iv lab').split(' '));

export function tokens(text: string): string[] {
  const words = String(text ?? '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? [];
  return words.map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

type Group = { title: RegExp; topics: RegExp };
const GROUPS: Group[] = [
  { title: /data\s*structure|algorithm|\bdsa\b/i, topics: /binary search|linked list|\bstacks?\b|\bqueues?\b|\bheaps?\b|\btrees?\b|\bbst\b|graph|sorting|\bsort\b|hash|\barrays?\b|recursion|big[- ]?o\b|time complexity|dynamic programming|greedy|\bbfs\b|\bdfs\b|\btrie\b/i },
  { title: /programming|\bc\+\+|\bc\b|java|python|object[- ]oriented|\boop\b|coding|computer science/i, topics: /\bc\+\+|\bc\b|python|java\b|pointer|\bloops?\b|function|variable|compile|syntax|\bclass(es)?\b|\bobjects?\b|segmentation fault|\bcode\b|recursion|\barrays?\b|\bstruct\b/i },
  { title: /database|dbms|\bsql\b/i, topics: /\bsql\b|\bquery|\bjoins?\b|normali[sz]ation|relational|dbms|er diagram|transaction|\bacid\b|primary key|foreign key|database|ডাটাবেস|ডেটাবেস/i },
  { title: /linear algebra|matri|algebra/i, topics: /matri(x|ces)|\bvectors?\b|eigen|determinant|\brank\b|\bbasis\b|\bspan\b|linear (transformation|system|independence)|gauss|inverse/i },
  { title: /calculus|mathematic|\bmath|differential|integral|statistic|probability|numerical/i, topics: /derivative|integra|\blimits?\b|differential|\bseries\b|probability|variance|bayes|distribution|equation|theorem|mean\b/i },
  { title: /physics/i, topics: /\bforce|velocity|acceleration|energy|momentum|newton|\bwaves?\b|optics|electric|magnetic|thermodynamic|quantum|voltage/i },
  { title: /digital|logic|circuit|electronic|computer (architecture|organi[sz]ation)/i, topics: /\bgates?\b|boolean|flip[- ]?flop|karnaugh|k-map|\badder|multiplexer|decoder|latch|truth table|combinational|sequential|\bnand\b|\bnor\b|\bxor\b|\bregisters?\b|\bcounters?\b/i },
  { title: /operating system/i, topics: /\bprocess(es)?\b|\bthreads?\b|scheduling|deadlock|semaphore|mutex|paging|virtual memory|kernel|file system/i },
  { title: /network|internet|communication/i, topics: /\btcp\b|\budp\b|ip address|\bdns\b|\bhttp|routing|packet|\bosi\b|socket|subnet|ethernet|wireshark/i },
  { title: /theory of computation|automata|algorithm/i, topics: /np-?complete|\bnp\b|\bp vs np\b|turing|automata|\bdfa\b|\bnfa\b|regular expression|complexity class|pspace/i },
];

function score(title: string, questionTokens: Set<string>, questionText: string): number {
  let s = 0;
  const lowered = title.toLowerCase();
  if (lowered.length >= 4 && questionText.includes(lowered)) s += 3;
  for (const t of new Set(tokens(title))) if (t.length >= 3 && !STOP.has(t) && questionTokens.has(t)) s += 3;
  for (const g of GROUPS) if (g.title.test(title) && g.topics.test(questionText)) s += CONFIDENT;
  return s;
}

/** Up to 3 confident matches. No confident match -> the 5 most recent courses, flagged matched:false. Empty stays empty. */
export function selectCourseTitles(titles: string[], question: string, previousUserMessage = ''): { titles: string[]; matched: boolean } {
  if (!titles.length) return { titles: [], matched: false };
  const text = `${question} ${previousUserMessage}`.toLowerCase().normalize('NFKC');
  const qTokens = new Set(tokens(text));
  const ranked = titles
    .map((title, index) => ({ title, index, s: score(title, qTokens, text) }))
    .filter(c => c.s >= CONFIDENT)
    .sort((a, b) => b.s - a.s || a.index - b.index)
    .slice(0, MAX_RELEVANT);
  return ranked.length
    ? { titles: ranked.map(c => c.title), matched: true }
    : { titles: titles.slice(0, FALLBACK_COUNT), matched: false };
}