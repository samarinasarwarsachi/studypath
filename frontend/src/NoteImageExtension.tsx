/**
 * NoteImageExtension.tsx
 *
 * Custom Tiptap image node. Features:
 *  - Stores data-file-id so signed URLs can be refreshed on every load
 *  - Supports width (pixels) and align (left | center | right)
 *  - Inline resize handle on the right edge (drag to resize)
 *  - Bubble controls when selected: align left / centre / right + delete
 *
 * No base64 is ever stored; images are always uploaded first.
 */

import React, { useCallback, useRef } from 'react';
import { Image } from '@tiptap/extension-image';
import {
  mergeAttributes,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { api } from './api';
import {
  noteImageStateMessage,
  resolveNoteImageUrl,
  type NoteImageResolutionState,
  type NoteImageUrlResponse,
} from './noteImageProcessing';

export type ImageAlignment = 'left' | 'center' | 'right';

// ─── Extend the built-in Image node ──────────────────────────────────────────

export const NoteImage = Image.extend({
  name: 'noteImage',

  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      title: { default: null },
      /** Permanent file-row ID; used to refresh expired signed URLs on load. */
      'data-file-id': {
        default: null,
        parseHTML: el => el.getAttribute('data-file-id') ?? null,
        renderHTML: attrs =>
          attrs['data-file-id'] ? { 'data-file-id': String(attrs['data-file-id']) } : {},
      },
      scanState: {
        default: null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
      /** Display width in pixels. null = natural size (capped to 100%). */
      width: {
        default: null,
        parseHTML: el => {
          const w = el.getAttribute('width');
          if (w && !isNaN(Number(w))) return Number(w);
          if (el.style.width) {
            const parsed = parseInt(el.style.width, 10);
            if (!isNaN(parsed)) return parsed;
          }
          return null;
        },
        renderHTML: attrs => (attrs.width ? { width: String(attrs.width) } : {}),
      },
      /** Horizontal alignment: 'left' | 'center' | 'right'. */
      align: {
        default: 'left' as ImageAlignment,
        parseHTML: el => {
          const dataAlign = el.getAttribute('data-align') as ImageAlignment | null;
          if (dataAlign === 'center' || dataAlign === 'right' || dataAlign === 'left') {
            return dataAlign;
          }
          const style = el.getAttribute('style') || '';
          if (
            style.includes('margin:0 auto') ||
            style.includes('margin: 0 auto') ||
            style.includes('margin-left:auto;margin-right:auto') ||
            style.includes('margin-left: auto; margin-right: auto') ||
            (el.style.marginLeft === 'auto' && el.style.marginRight === 'auto')
          ) {
            return 'center';
          }
          if (
            style.includes('margin-left:auto') ||
            style.includes('margin-left: auto') ||
            el.style.marginLeft === 'auto'
          ) {
            return 'right';
          }
          return 'left';
        },
        renderHTML: attrs => ({
          'data-align': attrs.align || 'left',
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'img[src], img[data-file-id]',
        getAttrs: dom => {
          if (typeof dom === 'string') return {};
          const el = dom as HTMLElement;
          const dataAlign = el.getAttribute('data-align') as ImageAlignment | null;
          const style = el.getAttribute('style') || '';
          let align: ImageAlignment = 'left';
          if (dataAlign === 'center' || dataAlign === 'right' || dataAlign === 'left') {
            align = dataAlign;
          } else if (
            style.includes('margin:0 auto') ||
            style.includes('margin: 0 auto') ||
            style.includes('margin-left:auto;margin-right:auto') ||
            style.includes('margin-left: auto; margin-right: auto') ||
            (el.style.marginLeft === 'auto' && el.style.marginRight === 'auto')
          ) {
            align = 'center';
          } else if (
            style.includes('margin-left:auto') ||
            style.includes('margin-left: auto') ||
            el.style.marginLeft === 'auto'
          ) {
            align = 'right';
          }

          const fileId = el.getAttribute('data-file-id');
          const widthAttr = el.getAttribute('width');
          const widthStyle = el.style.width ? parseInt(el.style.width, 10) : null;
          const width = widthAttr
            ? Number(widthAttr)
            : widthStyle && !isNaN(widthStyle)
              ? widthStyle
              : null;

          return {
            src: el.getAttribute('src'),
            alt: el.getAttribute('alt'),
            title: el.getAttribute('title'),
            'data-file-id': fileId || null,
            width,
            align,
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const align: ImageAlignment = node?.attrs?.align || HTMLAttributes['data-align'] || 'left';
    const width: number | null = node?.attrs?.width || (HTMLAttributes.width ? Number(HTMLAttributes.width) : null);

    const styleParts: string[] = [];
    if (width) styleParts.push(`width:${width}px`);
    styleParts.push('max-width:100%');

    if (align === 'center') {
      styleParts.push('display:block');
      styleParts.push('margin-left:auto');
      styleParts.push('margin-right:auto');
    } else if (align === 'right') {
      styleParts.push('display:block');
      styleParts.push('margin-left:auto');
      styleParts.push('margin-right:0');
    } else {
      styleParts.push('display:block');
      styleParts.push('margin-right:auto');
    }

    return [
      'img',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        'data-align': align,
        style: styleParts.join(';'),
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(NoteImageView);
  },
});

// ─── NodeView (React) ─────────────────────────────────────────────────────────

function NoteImageView({ node, updateAttributes, selected, deleteNode }: NodeViewProps) {
  const { src, alt, title, width, align, scanState } = node.attrs as {
    src: string | null;
    alt: string | null;
    title: string | null;
    width: number | null;
    align: ImageAlignment;
    scanState: NoteImageResolutionState | null;
  };
  const fileId = node.attrs['data-file-id'] as string | number | null;
  const state = scanState === 'available' ? 'error' : scanState ?? 'unavailable';

  const imgRef = useRef<HTMLImageElement>(null);
  const imageRecoveryStarted = useRef(false);
  const resizeStartX = useRef(0);
  const resizeStartW = useRef(0);

  const handleImageError = useCallback(async () => {
    if (!fileId || imageRecoveryStarted.current) {
      updateAttributes({ src: null, scanState: 'error' });
      return;
    }

    imageRecoveryStarted.current = true;
    const result = await resolveNoteImageUrl(
      () => api<NoteImageUrlResponse>(`/notes/images/${fileId}/url`),
    );
    if (result.state === 'available' && result.url !== src) {
      updateAttributes({ src: result.url, scanState: 'available' });
      return;
    }
    updateAttributes({ src: null, scanState: result.state === 'unavailable' ? 'unavailable' : 'error' });
  }, [fileId, src, updateAttributes]);

  // Wrapper text-align mirrors the image's block alignment
  const wrapStyle: React.CSSProperties =
    align === 'center' ? { textAlign: 'center' } :
    align === 'right'  ? { textAlign: 'right' }  :
                         { textAlign: 'left' };

  const imgStyle: React.CSSProperties = {
    width:     width ? `${width}px` : undefined,
    maxWidth:  '100%',
    display:   'inline-block',
    verticalAlign: 'top',
    borderRadius: 4,
    outline:   selected ? '2px solid var(--pill)' : 'none',
    outlineOffset: 2,
  };

  // Right-edge drag-to-resize
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizeStartX.current = e.clientX;
    resizeStartW.current = imgRef.current?.offsetWidth ?? (width ?? 400);

    const onMove = (ev: MouseEvent) => {
      const newW = Math.max(60, resizeStartW.current + (ev.clientX - resizeStartX.current));
      updateAttributes({ width: Math.round(newW) });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [width, updateAttributes]);

  return (
    <NodeViewWrapper
      as="div"
      className={`ne-img-wrap ne-img-align-${align || 'left'}`}
      style={{ display: 'block', width: '100%', userSelect: 'none', ...wrapStyle }}
      data-drag-handle
    >
      <span style={{ position: 'relative', display: 'inline-block' }}>
        {src ? (
          <img
            ref={imgRef}
            src={src}
            alt={alt ?? ''}
            title={title ?? undefined}
            style={imgStyle}
            draggable={false}
            onError={() => { void handleImageError(); }}
          />
        ) : (
          <span
            className={`ne-img-scan-state ne-img-scan-${state}`}
            role={state === 'unavailable' ? 'alert' : 'alert'}
            style={{
              display: 'inline-block',
              maxWidth: '100%',
              padding: '10px 14px',
              border: '1px solid currentColor',
              borderRadius: 6,
              color: state === 'unavailable' ? 'var(--danger, #9b2c2c)' : 'var(--muted, #52616b)',
              background: 'rgba(255,255,255,.82)',
            }}
          >
            {noteImageStateMessage(state, alt)}
          </span>
        )}

        {/* Bubble: shown when image is selected */}
        {selected && (
          <span className="ne-img-bubble" contentEditable={false}>
            <button
              type="button"
              className={`ne-img-bubble-btn${align === 'left' ? ' active' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => updateAttributes({ align: 'left' })}
              title="Align left"
              aria-label="Align image left"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="21" y1="6" x2="3" y2="6"/><line x1="15" y1="12" x2="3" y2="12"/><line x1="17" y1="18" x2="3" y2="18"/>
              </svg>
            </button>
            <button
              type="button"
              className={`ne-img-bubble-btn${align === 'center' ? ' active' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => updateAttributes({ align: 'center' })}
              title="Align centre"
              aria-label="Align image centre"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="6"/><line x1="21" y1="12" x2="3" y2="12"/><line x1="18" y1="18" x2="6" y2="18"/>
              </svg>
            </button>
            <button
              type="button"
              className={`ne-img-bubble-btn${align === 'right' ? ' active' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => updateAttributes({ align: 'right' })}
              title="Align right"
              aria-label="Align image right"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="12" x2="9" y2="12"/><line x1="21" y1="18" x2="7" y2="18"/>
              </svg>
            </button>
            <span className="ne-img-bubble-sep" aria-hidden="true"/>
            <button
              type="button"
              className="ne-img-bubble-btn danger"
              onMouseDown={e => e.preventDefault()}
              onClick={() => deleteNode()}
              title="Delete image"
              aria-label="Delete image"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>
              </svg>
            </button>
          </span>
        )}

        {/* Right-edge resize handle */}
        {selected && src && (
          <span
            className="ne-img-resize-handle"
            onMouseDown={startResize}
            aria-label="Resize image"
            role="separator"
            aria-orientation="vertical"
            contentEditable={false}
          />
        )}
      </span>
    </NodeViewWrapper>
  );
}
