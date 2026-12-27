export interface ChatTheme {
  id: string;
  name: string;
  subtitle: string;
  accent: string;
  outgoing: string;
  outgoingText: string;
  incoming: string;
  incomingText: string;
  headerBg: string;
  headerText: string;
  composerBg: string;
  wallpaper: string;
  bgSize?: string;
  bgRepeat?: string;
  swatch: string;
}

const makePatternSvg = (shapes: string, bg: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180' viewBox='0 0 180 180'>` +
      `<rect width='180' height='180' fill='${bg}'/>` +
      shapes +
      `</svg>`
  )}")`;

export const CHAT_THEMES: ChatTheme[] = [
  {
    id: 'default',
    name: 'Default',
    subtitle: 'StudyPath theme',
    accent: 'var(--pill)',
    outgoing: 'var(--pill)',
    outgoingText: '#ffffff',
    incoming: 'var(--soft)',
    incomingText: 'var(--ink)',
    headerBg: 'var(--bar)',
    headerText: 'var(--ink)',
    composerBg: 'var(--bar)',
    wallpaper: 'var(--mbox)',
    swatch: 'linear-gradient(135deg, #3b8aa5, #56b982)',
  },
  {
    id: 'lucky_pink',
    name: 'Lucky pink',
    subtitle: 'Playful pastel charms',
    accent: '#8a346e',
    outgoing: '#8a346e',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#231622',
    headerBg: '#f9bedb',
    headerText: '#2d1226',
    composerBg: '#f9bedb',
    wallpaper: makePatternSvg(
      `<g opacity='0.34'>` +
        `<path d='M30 46c-8-10-20-6-20 4 0 12 20 22 20 22s20-10 20-22c0-10-12-14-20-4Z' fill='#e64980'/>` +
        `<circle cx='120' cy='40' r='16' fill='#f06595'/><circle cx='120' cy='40' r='7' fill='#fff0f6'/><text x='120' y='44' font-size='10' font-family='sans-serif' font-weight='700' text-anchor='middle' fill='#a61e4d'>8</text>` +
        `<text x='72' y='118' font-size='34' font-family='sans-serif' font-weight='900' fill='#e64980' transform='rotate(-12 72 118)'>7</text>` +
        `<circle cx='150' cy='115' r='5' fill='#f783ac'/><circle cx='162' cy='102' r='4' fill='#ffdeeb'/><circle cx='140' cy='104' r='4' fill='#e64980'/>` +
        `<path d='M25 140l6 12 13 2-9 9 2 13-12-6-12 6 2-13-9-9 13-2Z' fill='#faa2c1'/>` +
        `<circle cx='128' cy='150' r='14' fill='none' stroke='#d6336c' stroke-width='5'/>` +
        `<path d='M78 30l4 8 9 1-6 6 1 9-8-4-8 4 1-9-6-6 9-1Z' fill='#fff0f6'/>` +
      `</g>`,
      '#ffc9e2'
    ),
    bgSize: '180px 180px',
    bgRepeat: 'repeat',
    swatch: 'linear-gradient(135deg, #ffc9e2, #a61e4d)',
  },
  {
    id: 'glow_pup',
    name: 'Glow Pup',
    subtitle: 'Neon cosmic violet',
    accent: '#9b5de5',
    outgoing: 'linear-gradient(135deg, #7b2cbf, #f15bb5)',
    outgoingText: '#ffffff',
    incoming: 'rgba(38,24,62,0.88)',
    incomingText: '#f5eeff',
    headerBg: '#1c1033',
    headerText: '#f5eeff',
    composerBg: '#1c1033',
    wallpaper: 'radial-gradient(circle at 20% 20%, rgba(241,91,181,0.28), transparent 48%), radial-gradient(circle at 80% 75%, rgba(0,187,249,0.25), transparent 50%), #140b24',
    swatch: 'linear-gradient(135deg, #f15bb5, #7b2cbf, #00bbf9)',
  },
  {
    id: 'odyssey',
    name: 'The Odyssey',
    subtitle: 'Deep midnight sea',
    accent: '#2c6fb8',
    outgoing: '#1f5a99',
    outgoingText: '#ffffff',
    incoming: 'rgba(19,35,56,0.9)',
    incomingText: '#e6f0fb',
    headerBg: '#0f1f33',
    headerText: '#e6f0fb',
    composerBg: '#0f1f33',
    wallpaper: 'radial-gradient(circle at 75% 15%, rgba(72,149,239,0.22), transparent 45%), linear-gradient(180deg, #0b1626 0%, #12263f 100%)',
    swatch: 'linear-gradient(135deg, #0b1626, #2c6fb8)',
  },
  {
    id: 'ocean',
    name: 'Ocean Breeze',
    subtitle: 'Bright cyan & sky',
    accent: '#0b7285',
    outgoing: '#0c8599',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.9)',
    incomingText: '#0b2e36',
    headerBg: '#c5ecf4',
    headerText: '#0b2e36',
    composerBg: '#c5ecf4',
    wallpaper: 'radial-gradient(circle at 15% 10%, rgba(255,255,255,0.55), transparent 45%), linear-gradient(180deg, #d7f3f9 0%, #b5e4ee 100%)',
    swatch: 'linear-gradient(135deg, #d7f3f9, #0c8599)',
  },
  {
    id: 'pixel_dreamscape',
    name: 'Pixel Dreamscape',
    subtitle: 'Pastel cloud sky',
    accent: '#5c7cfa',
    outgoing: 'linear-gradient(135deg, #5c7cfa, #845ef7)',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#262b4d',
    headerBg: '#dce4ff',
    headerText: '#262b4d',
    composerBg: '#dce4ff',
    wallpaper: 'radial-gradient(circle at 20% 80%, rgba(255,204,230,0.6), transparent 50%), radial-gradient(circle at 80% 20%, rgba(165,216,255,0.7), transparent 52%), #e7ecff',
    swatch: 'linear-gradient(135deg, #a5d8ff, #845ef7, #fcc2d7)',
  },
  {
    id: 'forest',
    name: 'Forest Zen',
    subtitle: 'Calming sage leaves',
    accent: '#2f6f4e',
    outgoing: '#2f6f4e',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#193827',
    headerBg: '#cfe5d3',
    headerText: '#193827',
    composerBg: '#cfe5d3',
    wallpaper: 'radial-gradient(circle at 85% 85%, rgba(64,145,108,0.18), transparent 48%), linear-gradient(180deg, #e5f3e7 0%, #d2e8d6 100%)',
    swatch: 'linear-gradient(135deg, #d2e8d6, #2f6f4e)',
  },
  {
    id: 'sunset',
    name: 'Warm Sunset',
    subtitle: 'Amber peach glow',
    accent: '#c25937',
    outgoing: 'linear-gradient(135deg, #d96b43, #c2415c)',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#422016',
    headerBg: '#fbdcc9',
    headerText: '#422016',
    composerBg: '#fbdcc9',
    wallpaper: 'radial-gradient(circle at 80% 15%, rgba(255,183,107,0.45), transparent 50%), linear-gradient(180deg, #ffefe5 0%, #f9d4c2 100%)',
    swatch: 'linear-gradient(135deg, #ffb76b, #c2415c)',
  },
  {
    id: 'lavender',
    name: 'Lavender Dusk',
    subtitle: 'Soft twilight violet',
    accent: '#6f42c1',
    outgoing: '#6f42c1',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#2c1e4a',
    headerBg: '#e5d9fa',
    headerText: '#2c1e4a',
    composerBg: '#e5d9fa',
    wallpaper: 'radial-gradient(circle at 18% 25%, rgba(177,151,252,0.35), transparent 50%), linear-gradient(180deg, #f1ebfc 0%, #e1d4f9 100%)',
    swatch: 'linear-gradient(135deg, #e5d9fa, #6f42c1)',
  },
  {
    id: 'sky_garden',
    name: 'Sky Garden',
    subtitle: 'Fresh mint & sky',
    accent: '#099268',
    outgoing: 'linear-gradient(135deg, #12b886, #228be6)',
    outgoingText: '#ffffff',
    incoming: 'rgba(255,255,255,0.92)',
    incomingText: '#14332d',
    headerBg: '#d3f5ec',
    headerText: '#14332d',
    composerBg: '#d3f5ec',
    wallpaper: 'radial-gradient(circle at 15% 15%, rgba(116,192,252,0.35), transparent 50%), radial-gradient(circle at 85% 85%, rgba(99,230,190,0.35), transparent 50%), #e9fbf6',
    swatch: 'linear-gradient(135deg, #63e6be, #228be6)',
  },
  {
    id: 'mono',
    name: 'Monochrome',
    subtitle: 'Clean minimal slate',
    accent: '#343a40',
    outgoing: '#2b3035',
    outgoingText: '#ffffff',
    incoming: '#f1f3f5',
    incomingText: '#1a1d20',
    headerBg: '#f8f9fa',
    headerText: '#1a1d20',
    composerBg: '#f8f9fa',
    wallpaper: '#ffffff',
    swatch: 'linear-gradient(135deg, #dee2e6, #212529)',
  },
];

export const getChatTheme = (id?: string | null): ChatTheme =>
  CHAT_THEMES.find((t) => t.id === id) || CHAT_THEMES[0];
