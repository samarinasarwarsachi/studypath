import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addRecentSearch, getRecentSearches, removeRecentSearch } from './recentSearches';

const tokenFor = (sub: string) => `x.${btoa(JSON.stringify({ sub }))}.x`;

describe('recent Courses searches', () => {
  beforeEach(() => {
    const data: Record<string, any> = {
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => { data[k] = v; },
      token: tokenFor('user-a'),
    };
    vi.stubGlobal('localStorage', data);
  });

  it('keeps the newest first without repeats', () => {
    ['physics', 'chemistry', 'Physics'].forEach(addRecentSearch);
    expect(getRecentSearches()).toEqual(['Physics', 'chemistry']);
    removeRecentSearch('physics');
    expect(getRecentSearches()).toEqual(['chemistry']);
  });

  it('keeps at most 20 searches', () => {
    for (let i = 0; i < 25; i++) addRecentSearch(`topic ${i}`);
    expect(getRecentSearches()).toHaveLength(20);
    expect(getRecentSearches()[0]).toBe('topic 24');
  });

  it('never shows one account the searches of another', () => {
    addRecentSearch('physics');
    localStorage.token = tokenFor('user-b');
    expect(getRecentSearches()).toEqual([]);
  });
});
