/* Recent Courses searches, kept in this browser separately for each account. */
const MAX = 20;

const recentSearchesKey = () => {
  try {
    const sub = JSON.parse(atob(String(localStorage.token || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || '';
    return `studypath:recent-searches:${sub}`;
  } catch {
    return 'studypath:recent-searches:anon';
  }
};

export const getRecentSearches = (): string[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recentSearchesKey()) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && !!x) : [];
  } catch {
    return [];
  }
};

const without = (text: string) => getRecentSearches().filter(x => x.toLowerCase() !== text.toLowerCase());
const save = (list: string[]) => {
  try { localStorage.setItem(recentSearchesKey(), JSON.stringify(list)); } catch { /* ignore storage errors */ }
};

/** Puts a search first; the same text is never listed twice. */
export const addRecentSearch = (text: string) => save([text, ...without(text)].slice(0, MAX));
export const removeRecentSearch = (text: string) => save(without(text));
