// First page of an uploaded PDF, drawn only when the card scrolls into view.
import React from 'react';
import { api } from './api';

const covers = new Map<string, string>();

/** path: API route returning { url }. version: changes when the file is replaced. */
export default function PdfCover({ path, title, version = '' }: { path: string; title: string; version?: string }) {
  const key = `${path}#${version}`;
  const box = React.useRef<HTMLDivElement>(null);
  const [src, setSrc] = React.useState(covers.get(key) ?? '');

  React.useEffect(() => {
    if (src || !box.current) return;
    let gone = false;
    const draw = async () => {
      const [pdfjs, file] = await Promise.all([import('pdfjs-dist'), api<{ url: string }>(path)]);
      pdfjs.GlobalWorkerOptions.workerSrc =
        new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const task = pdfjs.getDocument({ url: file.url, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true });
      try {
        const page = await (await task.promise).getPage(1);
        const viewport = page.getViewport({ scale: 320 / page.getViewport({ scale: 1 }).width });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
        const image = canvas.toDataURL('image/jpeg', 0.75);
        covers.set(key, image);
        if (!gone) setSrc(image);
      } finally {
        void task.destroy();
      }
    };
    const watcher = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      draw().catch(e => console.warn('Could not draw the PDF cover', e));
    });
    watcher.observe(box.current);
    return () => { gone = true; watcher.disconnect(); };
  }, [key, path, src]);

  return src
    ? <img className="nt-thumb" src={src} alt={`First page of ${title}`} />
    : <div ref={box} className="nt-thumb" />;
}