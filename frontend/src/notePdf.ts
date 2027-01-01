// Turns the on-screen pages into a PDF, saves it, and opens it in the project's reader.
import html2canvas from "html2canvas-pro";
import { jsPDF } from "jspdf";
import { api } from "./api";
import { viewFile } from "./shared";
import { PAGE } from "./notePagination";

export async function savePdf(noteId: string | number, sheet: HTMLElement, pages: number) {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  let thumb = "";
  for (let i = 0; i < pages; i++) {
    const canvas = await html2canvas(sheet, {
      scale: 1.5, useCORS: true,
      onclone: (_doc, el) => { el.style.zoom = "1"; el.querySelectorAll(".ne-find").forEach((n) => n.classList.remove("ne-find", "ne-find-active")); el.querySelectorAll(".ne-code-copy").forEach((n) => n.remove()); }, // PDF is always 100% backgroundColor: "#ffffff",
      y: i * (PAGE.height + PAGE.gap), width: PAGE.width, height: PAGE.height,
    });
    if (!i) {
      const small = document.createElement("canvas");
      small.width = 320;
      small.height = Math.round((320 * PAGE.height) / PAGE.width);
      small.getContext("2d")!.drawImage(canvas, 0, 0, small.width, small.height);
      thumb = small.toDataURL("image/jpeg", 0.75);
    }
    if (i) pdf.addPage();
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.85), "JPEG", 0, 0, 595.28, 841.89);
  }
  const form = new FormData();
  form.append("file", pdf.output("blob"), "note.pdf");
  form.append("thumb", thumb);
  await api(`/notes/${noteId}/pdf`, { method: "PUT", form });
}

/** Opens the saved PDF. Returns false if there is no up-to-date PDF yet. */
export async function openNotePdf(noteId: string | number, title: string): Promise<boolean> {
  const { data } = await api<{ data: string | null }>(`/notes/${noteId}/pdf`);
  if (!data) return false;
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  viewFile({ url, name: `${title || "Note"}.pdf`, mime: "application/pdf", canEdit: true });
  return true;
}