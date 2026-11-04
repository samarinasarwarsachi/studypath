export interface ThemeDefinition {
  id: string;
  name: string;
  mode: 'light' | 'dark';
  tagline: string;
  preview: {
    bg1: string;
    bg2: string;
    pill: string;
    tile: string;
    ink: string;
  };
}

export const THEMES: ThemeDefinition[] = [
  {
    id: 'ocean',
    name: 'Ocean Breeze',
    mode: 'light',
    tagline: 'Signature vibrant cyan & sky blue',
    preview: {
      bg1: '#d6eaf1',
      bg2: '#a9d4e0',
      pill: '#3b8aa5',
      tile: '#3f93ab',
      ink: '#005f7e',
    },
  },
  {
    id: 'dark',
    name: 'Midnight Study',
    mode: 'dark',
    tagline: 'Cool dark teal for night owls',
    preview: {
      bg1: '#0b1f26',
      bg2: '#10303a',
      pill: '#2a7b94',
      tile: '#1f6a82',
      ink: '#a9e3f2',
    },
  },
  {
    id: 'forest',
    name: 'Forest Zen',
    mode: 'light',
    tagline: 'Calming sage & herbal greens',
    preview: {
      bg1: '#deecdf',
      bg2: '#bdd9c2',
      pill: '#3d865c',
      tile: '#4b986b',
      ink: '#1c4d31',
    },
  },
  {
    id: 'sunset',
    name: 'Warm Sunset',
    mode: 'light',
    tagline: 'Soft parchment & cozy amber sepia',
    preview: {
      bg1: '#faeadf',
      bg2: '#f3cebe',
      pill: '#c4623f',
      tile: '#d27450',
      ink: '#783824',
    },
  },
  {
    id: 'lavender',
    name: 'Lavender Dusk',
    mode: 'dark',
    tagline: 'Soothing violet & deep slate night',
    preview: {
      bg1: '#161426',
      bg2: '#241f3b',
      pill: '#7554b5',
      tile: '#533c87',
      ink: '#e4dcfa',
    },
  },
  {
    id: 'obsidian',
    name: 'OLED Obsidian',
    mode: 'dark',
    tagline: 'Ultra-dark minimalism with electric blue',
    preview: {
      bg1: '#0d1015',
      bg2: '#161b22',
      pill: '#388bfd',
      tile: '#252e3b',
      ink: '#e6edf3',
    },
  },
];

export const DEFAULT_THEME_ID = 'ocean';

export function getSavedThemeId(): string {
  try {
    const saved = localStorage.getItem('studypath_theme');
    if (saved && THEMES.some(t => t.id === saved)) {
      return saved;
    }
  } catch {}
  return DEFAULT_THEME_ID;
}

export function applyTheme(themeId: string): ThemeDefinition {
  const target = THEMES.find(t => t.id === themeId) || THEMES[0];
  try {
    localStorage.setItem('studypath_theme', target.id);
  } catch {}
  document.body.dataset.theme = target.id;
  document.documentElement.dataset.theme = target.id;
  return target;
}

