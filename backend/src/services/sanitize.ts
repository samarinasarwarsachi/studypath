import sanitizeHtml from 'sanitize-html';

/**
 * HTML sanitizer configuration for StudyPath note content.
 * Strictly allows only tags, attributes and styles that the Tiptap note editor produces.
 * Strips script tags, event handlers (onclick, onerror, etc.) and javascript: URLs.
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
      color: [/.*/],
      'background-color': [/.*/],
      'text-align': [/^(left|right|center|justify)$/i],
      'font-size': [/.*/],
    },
    h1: {
      color: [/.*/],
      'background-color': [/.*/],
      'text-align': [/^(left|right|center|justify)$/i],
      'font-size': [/.*/],
    },
    h2: {
      color: [/.*/],
      'background-color': [/.*/],
      'text-align': [/^(left|right|center|justify)$/i],
      'font-size': [/.*/],
    },
    h3: {
      color: [/.*/],
      'background-color': [/.*/],
      'text-align': [/^(left|right|center|justify)$/i],
      'font-size': [/.*/],
    },
    span: {
      color: [/.*/],
      'background-color': [/.*/],
      'text-align': [/^(left|right|center|justify)$/i],
      'font-size': [/.*/],
    },
    mark: {
      color: [/.*/],
      'background-color': [/.*/],
    },
    img: {
      width: [/.*/],
      'max-width': [/.*/],
      display: [/.*/],
      margin: [/.*/],
      'margin-left': [/.*/],
      'margin-right': [/.*/],
    },
    th: {
      'text-align': [/^(left|right|center|justify)$/i],
    },
    td: {
      'text-align': [/^(left|right|center|justify)$/i],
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
