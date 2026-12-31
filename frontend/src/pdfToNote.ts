// Copies the text of an uploaded PDF into a new note, so it can be edited. The PDF stays unchanged.
import { api } from './api';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function pdfToNote(noteId: number, title: string, collectionId: number): Promise<number> {
  const [pdfjs, file] = await Promise.all([import('pdfjs-dist'), api<{ url: string }>(`/notes/${noteId}/file`)]);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({ url: file.url });
  let html = '';
  try {
    const pdf = await task.promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      const { items } = await (await pdf.getPage(p)).getTextContent();
      let paragraph = '';
      let lastY: number | null = null;
      const flush = () => {
        if (paragraph.trim()) html += `<p>${escape(paragraph.trim())}</p>`;
        paragraph = '';
      };
      for (const item of items) {
        if (!('str' in item) || !item.str) continue;
        const y = item.transform[5];
        // a gap bigger than normal line spacing starts a new paragraph
        if (lastY !== null && Math.abs(lastY - y) > (item.height || 10) * 1.7) flush();
        else if (lastY !== null && Math.abs(lastY - y) > 2) paragraph += ' ';
        paragraph += item.str;
        lastY = y;
      }
      flush();
    }
  } finally {
    void task.destroy();
  }
  if (!html) throw new Error('This PDF has no selectable text (it may be scanned), so it cannot be opened in the editor.');
  if (html.length > 200_000) throw new Error('This PDF is too long to open in the note editor.');
  const note = await api<{ id: number }>('/notes', {
    method: 'POST',
    body: { title, collection_id: collectionId, content: html },
  });
  return note.id;
}
