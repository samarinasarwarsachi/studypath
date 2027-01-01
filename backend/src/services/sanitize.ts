// import sanitizeHtml from 'sanitize-html';

// /**
//  * HTML sanitizer configuration for StudyPath note content.
//  * Strictly allows only tags, attributes and styles that the Tiptap note editor produces.
//  * Strips script tags, event handlers (onclick, onerror, etc.) and javascript: URLs.
//  */
// export const NOTE_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
//   allowedTags: [
//     'p',
//     'h1',
//     'h2',
//     'h3',
//     'strong',
//     'em',
//     'u',
//     's',
//     'code',
//     'pre',
//     'blockquote',
//     'hr',
//     'ul',
//     'ol',
//     'li',
//     'a',
//     'img',
//     'table',
//     'thead',
//     'tbody',
//     'tr',
//     'th',
//     'td',
//     'span',
//     'mark',
//     'label',
//     'input',
//   ],
//   allowedAttributes: {
//     a: ['href', 'target', 'rel'],
//     img: ['src', 'data-file-id', 'width', 'alt', 'data-align', 'style'],
//     p: ['style'],
//     h1: ['style'],
//     h2: ['style'],
//     h3: ['style'],
//     span: ['style'],
//     mark: ['data-color', 'style'],
//     ul: ['data-type'],
//     ol: ['data-type'],
//     li: ['data-type', 'data-checked'],
//     table: ['style'],
//     th: ['colspan', 'rowspan', 'colwidth', 'style'],
//     td: ['colspan', 'rowspan', 'colwidth', 'style'],
//     label: ['contenteditable'],
//     input: ['type', 'checked', 'disabled'],
//   },
//   allowedStyles: {
//     p: {
//       color: [/.*/],
//       'background-color': [/.*/],
//       'text-align': [/^(left|right|center|justify)$/i],
//       'font-size': [/.*/],
//     },
//     h1: {
//       color: [/.*/],
//       'background-color': [/.*/],
//       'text-align': [/^(left|right|center|justify)$/i],
//       'font-size': [/.*/],
//     },
//     h2: {
//       color: [/.*/],
//       'background-color': [/.*/],
//       'text-align': [/^(left|right|center|justify)$/i],
//       'font-size': [/.*/],
//     },
//     h3: {
//       color: [/.*/],
//       'background-color': [/.*/],
//       'text-align': [/^(left|right|center|justify)$/i],
//       'font-size': [/.*/],
//     },
//     span: {
//       color: [/.*/],
//       'background-color': [/.*/],
//       'text-align': [/^(left|right|center|justify)$/i],
//       'font-size': [/.*/],
//     },
//     mark: {
//       color: [/.*/],
//       'background-color': [/.*/],
//     },
//     img: {
//       width: [/.*/],
//       'max-width': [/.*/],
//       display: [/.*/],
//       margin: [/.*/],
//       'margin-left': [/.*/],
//       'margin-right': [/.*/],
//     },
//     th: {
//       'text-align': [/^(left|right|center|justify)$/i],
//     },
//     td: {
//       'text-align': [/^(left|right|center|justify)$/i],
//     },
//   },
//   allowedSchemes: ['http', 'https', 'mailto'],
//   allowedSchemesByTag: {
//     a: ['http', 'https', 'mailto'],
//     img: ['http', 'https'],
//   },
//   allowProtocolRelative: false,
// };

// /**
//  * Sanitises note HTML string.
//  */
// export function sanitizeNoteHtml(dirtyHtml: string): string {
//   if (!dirtyHtml || typeof dirtyHtml !== 'string') return '';
//   return sanitizeHtml(dirtyHtml, NOTE_SANITIZE_OPTIONS);
// }

import sanitizeHtml from 'sanitize-html';

// Only allow standard 6-digit hex colors.
// Accepts #rrggbb and rgb(r, g, b); the editor outputs the rgb form.
const HEX_COLOR = /^(#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i;

// Font sizes supported by the Note editor: 6px–120px.
const FONT_SIZE = /^(?:[6-9]|[1-9][0-9]|1[01][0-9]|120)px$/i;

// Image width: minimum 60px, maximum 10000px.
const IMAGE_WIDTH = /^(?:[6-9][0-9]|[1-9][0-9]{2,3}|10000)px$/i;

const TEXT_ALIGNMENT = /^(left|right|center|justify)$/i;

const IMAGE_MARGIN = /^(auto|0|0px)$/i;

/**
 * HTML sanitizer configuration for StudyPath note content.
 * Allows only the elements, attributes and CSS values
 * required by the Tiptap note editor.
 */
export const NOTE_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p',
    'h1',
    'h2',
    'h3',
    'strong',
    'em',
    'u',
    's',
    'code',
    'pre',
    'blockquote',
    'hr',
    'ul',
    'ol',
    'li',
    'a',
    'img',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'span',
    'mark',
    'label',
    'input',
  ],

  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    img: ['src', 'data-file-id', 'width', 'alt', 'data-align', 'style'],
    p: ['style'],
    h1: ['style'],
    h2: ['style'],
    h3: ['style'],
    span: ['style'],
    mark: ['data-color', 'style'],
    ul: ['data-type'],
    ol: ['data-type'],
    li: ['data-type', 'data-checked'],
    table: ['style'],
    th: ['colspan', 'rowspan', 'colwidth', 'style'],
    td: ['colspan', 'rowspan', 'colwidth', 'style'],
    label: ['contenteditable'],
    input: ['type', 'checked', 'disabled'],
  },

  allowedStyles: {
    p: {
      color: [HEX_COLOR],
      'background-color': [HEX_COLOR],
      'text-align': [TEXT_ALIGNMENT],
      'font-size': [FONT_SIZE],
    },
    h1: {
      color: [HEX_COLOR],
      'background-color': [HEX_COLOR],
      'text-align': [TEXT_ALIGNMENT],
      'font-size': [FONT_SIZE],
    },
    h2: {
      color: [HEX_COLOR],
      'background-color': [HEX_COLOR],
      'text-align': [TEXT_ALIGNMENT],
      'font-size': [FONT_SIZE],
    },
    h3: {
      color: [HEX_COLOR],
      'background-color': [HEX_COLOR],
      'text-align': [TEXT_ALIGNMENT],
      'font-size': [FONT_SIZE],
    },
    span: {
      color: [HEX_COLOR],
      'background-color': [HEX_COLOR],
      'text-align': [TEXT_ALIGNMENT],
      'font-size': [FONT_SIZE],
    },
    mark: {
      color: [/^(inherit|#[0-9a-fA-F]{6})$/i],
      'background-color': [HEX_COLOR],
    },
    img: {
      width: [IMAGE_WIDTH],
      'max-width': [/^100%$/],
      display: [/^block$/i],
      'margin-left': [IMAGE_MARGIN],
      'margin-right': [IMAGE_MARGIN],
    },
    th: {
      'text-align': [TEXT_ALIGNMENT],
      'background-color': [HEX_COLOR],
    },
    td: {
      'text-align': [TEXT_ALIGNMENT],
      'background-color': [HEX_COLOR],
    },
  },

  allowedSchemes: ['http', 'https', 'mailto'],

  allowedSchemesByTag: {
    a: ['http', 'https', 'mailto'],
    img: ['http', 'https'],
  },

  allowProtocolRelative: false,
};

/**
 * Sanitises note HTML string.
 */
export function sanitizeNoteHtml(dirtyHtml: string): string {
  if (!dirtyHtml || typeof dirtyHtml !== 'string') return '';

  return sanitizeHtml(dirtyHtml, NOTE_SANITIZE_OPTIONS);
}

export function noteImageFileIds(html: string): number[] {
  if (!html) return [];
  const ids = new Set<number>();
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const match = tag.match(/\bdata-file-id\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const raw = match?.[1] ?? match?.[2];
    if (!raw || !/^\d+$/.test(raw)) continue;
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
}
