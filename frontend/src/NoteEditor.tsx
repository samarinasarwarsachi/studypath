/**
 * NoteEditor.tsx — full-page Tiptap editor for /notes/edit/:id
 *
 * Features:
 *  • Back button, editable title input
 *  • Sticky Toolbar with all formatting controls
 *  • Tiptap StarterKit + Underline + TextStyle + Color + Highlight + TextAlign
 *    + FontSize + Placeholder + Link + TaskList + Table + NoteImage
 *  • Can insert the current profile photo by attaching its existing file record
 *  • Image upload: toolbar file picker, drag-and-drop onto paper, clipboard paste
 *    – Shows inline "Uploading…" placeholder; error toast on failure
 *    – Stores <img data-file-id="N"> in content; signed URLs are refreshed on load
 *  • Loading skeleton + error/404 state
 *  • Autosave: debounce 1 500 ms, PUT /notes/:id {title, content}
 *  • Save status: Saving… / Saved / Failed – Retry
 *  • Warn on tab close when dirty; Ctrl+S to save immediately
 *  • Legacy plain-text: wrap lines in <p>
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Dots } from "./Dots";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Underline from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import Link from "@tiptap/extension-link";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table } from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import NoteTableMenu, { ShadedCell, ShadedHeader } from "./NoteTableMenu";
import { Extension } from "@tiptap/core";
import { NoteImage } from "./NoteImageExtension";
import NoteToolbar from "./NoteToolbar";
import { TableResize } from "./tableResize";
import { NoteFind } from "./noteFind";
import NoteTableSideTools from "./NoteTableSideTools";
import { api } from "./api";
import { Pagination, PAGE } from "./notePagination";
import { savePdf, openNotePdf } from "./notePdf";
import { pdfToHtml } from "./pdfToNote";
import { CodeCopy } from "./codeCopy";
import { validateMultipartFile } from "./api";
import { openNoteFile, prefetchNoteFile, viewFile } from "./shared";
import { MultipartUploadStatus, useMultipartUpload } from "./MultipartUploadControl";
import {
  resolveNoteImageUrl,
  updateNoteImageNodes,
  type NoteImageUrlResponse,
} from "./noteImageProcessing";

// ─── Custom FontSize extension built on TextStyle ───────────────────────────

export const FontSize = Extension.create({
  name: "fontSize",

  addOptions() {
    return { types: ["textStyle"] };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => element.style.fontSize || null,
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${attributes.fontSize}` };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize:
        (fontSize: string) =>
        ({ chain }: any) =>
          chain().setMark("textStyle", { fontSize }).run(),
      unsetFontSize:
        () =>
        ({ chain }: any) =>
          chain()
            .setMark("textStyle", { fontSize: null })
            .removeEmptyTextStyle()
            .run(),
    };
  },
});

// ─── Types ───────────────────────────────────────────────────────────────────
interface NoteData {
  id: number;
  title: string;
  content: string;
  paper: string;
  color: string;
  collection: string;
  collection_id?: number;
  file_url?: string;
  file_name?: string;
  file_mime?: string;
}

type SaveStatus = "idle" | "saving" | "saved" | "error";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function paperStyle(p: string, c: string): React.CSSProperties {
  const bg = c === "peach" ? "#fdd8a8" : c === "blue" ? "#8fd3f6" : "#fff";
  const img =
    p === "grid"
      ? "linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)"
      : p === "graph"
        ? "linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)"
        : "none";
  return {
    backgroundColor: bg,
    backgroundImage: img,
    backgroundSize: p === "grid" ? "24px 24px" : "6px 6px",
  };
}

function normalizeLegacy(raw: string): string {
  if (!raw) return "";
  if (/^\s*<[a-zA-Z]/.test(raw)) return raw;
  return raw
    .split("\n")
    .map(
      (line) =>
        `<p>${
          line
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;") || "<br/>"
        }</p>`,
    )
    .join("");
}

/** Upload a File to POST /notes/images. */
async function uploadImage(
  file: File,
  fileId?: number,
): Promise<{ id: number; url: string | null; state: "available" | "unavailable" }> {
  if (fileId) {
    return api<{ id: number; url: string | null; state: "available" | "unavailable" }>("/notes/images", {
      method: "POST",
      body: { file_id: fileId },
    });
  }
  const form = new FormData();
  form.append("image", file);
  return api<{ id: number; url: string | null; state: "available" | "unavailable" }>("/notes/images", {
    method: "POST",
    form,
  });
}

/** Reuse an already-uploaded image and let the API add this user's Note reference. */
async function attachExistingImage(
  fileId: number | string,
): Promise<{ id: number; url: string | null; state: "available" | "unavailable" }> {
  return api<{ id: number; url: string | null; state: "available" | "unavailable" }>("/notes/images", {
    method: "POST",
    body: { file_id: fileId },
  });
}

async function refreshImageUrl(
  editor: NonNullable<ReturnType<typeof useEditor>>,
  fileId: string,
  signal: AbortSignal,
): Promise<void> {
  const result = await resolveNoteImageUrl(
    () => api<NoteImageUrlResponse>(`/notes/images/${fileId}/url`),
    { signal },
  );
  if (result.state === "cancelled") return;
  updateNoteImageNodes(editor, fileId, {
    src: result.state === "available" ? result.url : null,
    scanState: result.state,
  });
}

/**
 * Refresh signed URLs for available images. Legacy quarantined records fail closed.
 */
async function refreshImageUrls(
  editor: ReturnType<typeof useEditor>,
  signal: AbortSignal,
): Promise<void> {
  if (!editor) return;
  // Collect all noteImage nodes that have a data-file-id
  const toRefresh: Array<{ fileId: string }> = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "noteImage") {
      const fid = node.attrs["data-file-id"];
      if (fid && !toRefresh.some((r) => r.fileId === String(fid))) {
        toRefresh.push({ fileId: String(fid) });
      }
    }
  });
  if (!toRefresh.length) return;

  await Promise.all(
    toRefresh.map(({ fileId }) => refreshImageUrl(editor, fileId, signal)),
  );
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function Skeleton() {
  return (
    <div className="ne-skeleton" aria-busy="true" aria-label="Loading note…">
      <div
        className="ne-skel-line"
        style={{ width: "50%", height: 28, maxWidth: 360 }}
      />
      <div
        className="ne-skel-line"
        style={{ width: "100%", height: 18, maxWidth: 780 }}
      />
      <div
        className="ne-skel-line"
        style={{ width: "86%", height: 18, maxWidth: 670 }}
      />
      <div
        className="ne-skel-line"
        style={{ width: "72%", height: 18, maxWidth: 560 }}
      />
      <div
        className="ne-skel-line"
        style={{ width: "91%", height: 18, maxWidth: 710 }}
      />
      <div
        className="ne-skel-line"
        style={{ width: "60%", height: 18, maxWidth: 470 }}
      />
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function NoteEditor({ avatarFileId = null }: { avatarFileId?: number | string | null }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  // ── data state ────────────────────────────────────────────────────────────
  const [note, setNote] = useState<NoteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // ── editable fields ───────────────────────────────────────────────────────
  const [title, setTitle] = useState("");

  // ── lock state (Canva-style lock feature, persisted per note) ──────────────
  const [isLocked, setIsLocked] = useState(() => {
    return id
      ? localStorage.getItem(`studypath_note_locked_${id}`) === "true"
      : false;
  });

  useEffect(() => {
    if (!id) return;
    const saved =
      localStorage.getItem(`studypath_note_locked_${id}`) === "true";
    setIsLocked(saved);
  }, [id]);

  const toggleLock = useCallback(() => {
    setIsLocked((prev) => {
      const next = !prev;
      if (id) {
        if (next) {
          localStorage.setItem(`studypath_note_locked_${id}`, "true");
        } else {
          localStorage.removeItem(`studypath_note_locked_${id}`);
        }
      }
      return next;
    });
  }, [id]);

  // ── save state ────────────────────────────────────────────────────────────
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [isDirty, setIsDirty] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastSavedHtml = useRef("");
  const lastSavedTitle = useRef("");

  const titleRef = useRef(title);
  useEffect(() => {
    titleRef.current = title;
  }, [title]);

  // ── image upload error ────────────────────────────────────────────────────
  const [imgError, setImgError] = useState("");
  const multipart = useMultipartUpload();

  // ── pages + PDF ───────────────────────────────────────────────────────────
  const [pages, setPages] = useState(1);
  const [uploading, setUploading] = useState(0);
  const [scrollPage, setScrollPage] = useState<number | null>(null);
  const pageTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(pageTimer.current), []);
  const pagesRef = useRef(1);
  const pdfStale = useRef(false);
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem("ne-zoom")) || 1);
  const changeZoom = (step: number) => {
    const next = Math.min(2, Math.max(0.5, Math.round((zoom + step) * 10) / 10));
    localStorage.setItem("ne-zoom", String(next));
    setZoom(next);
  };
  const [pdfBusy, setPdfBusy] = useState(false);

  // ── Tiptap editor ─────────────────────────────────────────────────────────
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: false,
        underline: false,
      }),
      Placeholder.configure({ placeholder: "Start writing your note here…" }),
      Underline,
      TextStyle,
      Color,
      Highlight.extend({ inclusive: false }).configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      FontSize,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
        validate: (href) => /^(https?:\/\/|mailto:)/i.test(href),
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      ShadedHeader,
      ShadedCell,
      TableResize,
      NoteFind,
      CodeCopy,
      // Custom image node: stores data-file-id, supports resize + bubble menu
      NoteImage.configure({ allowBase64: false }),
      Pagination.configure({
        onPages: (n) => { pagesRef.current = n; setPages(n); },
      }),
    ],
    content: "",
    editable: !isLocked,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ transaction }) => {
      if (transaction.getMeta("preventAutosave")) return;
      markDirty();
    },
  });

  // Keep the editor in a ref so async callbacks always get the current instance
  const editorRef = useRef(editor);
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  const imagePollControllers = useRef(new Set<AbortController>());
  const imageOperationQueue = useRef<Promise<void>>(Promise.resolve());
  const withImageOperationQueue = useCallback(async (operation: () => Promise<void>) => {
    const previous = imageOperationQueue.current;
    let release!: () => void;
    imageOperationQueue.current = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      await operation();
    } finally {
      release();
    }
  }, []);
  const startImageUrlRefresh = useCallback((targetEditor: NonNullable<typeof editor>, fileId: string) => {
    const controller = new AbortController();
    imagePollControllers.current.add(controller);
    void refreshImageUrl(targetEditor, fileId, controller.signal)
      .catch(() => {
        updateNoteImageNodes(targetEditor, fileId, { src: null, scanState: "error" });
      })
      .finally(() => imagePollControllers.current.delete(controller));
  }, []);
  const startImageUrlsRefresh = useCallback((targetEditor: NonNullable<typeof editor>) => {
    const controller = new AbortController();
    imagePollControllers.current.add(controller);
    void refreshImageUrls(targetEditor, controller.signal)
      .catch(() => {
        const fileIds = new Set<string>();
        targetEditor.state.doc.descendants(node => {
          if (node.type.name === "noteImage" && node.attrs["data-file-id"]) {
            fileIds.add(String(node.attrs["data-file-id"]));
          }
        });
        for (const fileId of fileIds) {
          updateNoteImageNodes(targetEditor, fileId, { src: null, scanState: "error" });
        }
      })
      .finally(() => imagePollControllers.current.delete(controller));
  }, []);
  useEffect(() => () => {
    for (const controller of imagePollControllers.current) controller.abort();
    imagePollControllers.current.clear();
  }, []);

  // Sync TipTap editable state with lock status
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!isLocked);
  }, [editor, isLocked]);

  // ── autosave ──────────────────────────────────────────────────────────────

  // ── autosave ──────────────────────────────────────────────────────────────

  // Prevent overlapping PUT requests.
  const saveInFlight = useRef<Promise<boolean> | null>(null);

  const doSave = useCallback(async (): Promise<boolean> => {
    if (!id || !editor) return false;

    // Cancel any pending debounce timer.
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }

    // If another save is running, wait for it before saving newer content.
    if (saveInFlight.current) {
      const previousSaveSucceeded = await saveInFlight.current;

      if (!previousSaveSucceeded) return false;

      const latestHtml = editor.getHTML();
      const latestTitle = titleRef.current;

      if (
        latestHtml !== lastSavedHtml.current ||
        latestTitle !== lastSavedTitle.current
      ) {
        return doSave();
      }

      return true;
    }

    const html = editor.getHTML();
    const t = titleRef.current;

    // Nothing new to save.
    if (html === lastSavedHtml.current && t === lastSavedTitle.current) {
      setSaveStatus("saved");
      setIsDirty(false);
      return true;
    }

    setSaveStatus("saving");

    // Start one request and store its promise.
    const request: Promise<boolean> = (async () => {
      try {
        await api(`/notes/${id}`, {
          method: "PUT",
          body: { title: t, content: html },
        });

        lastSavedHtml.current = html;
        lastSavedTitle.current = t;

        return true;
      } catch {
        setSaveStatus("error");
        return false;
      }
    })();

    saveInFlight.current = request;

    const succeeded = await request;

    if (saveInFlight.current === request) {
      saveInFlight.current = null;
    }

    if (!succeeded) return false;

    // Check whether the user edited while this request was running.
    const latestHtml = editor.getHTML();
    const latestTitle = titleRef.current;

    if (latestHtml !== html || latestTitle !== t) {
      setIsDirty(true);

      // Save the newer content after the older request completes.
      return doSave();
    }

    setSaveStatus("saved");
    setIsDirty(false);

    return true;
  }, [id, editor]);

  const markDirty = useCallback(() => {
    pdfStale.current = true;
    setIsDirty(true);
    setSaveStatus("idle");

    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
    }

    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      void doSave();
    }, 1500);
  }, [doSave]);

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isLocked) return;

    setTitle(e.target.value);
    markDirty();
  };

  // Ctrl+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();

        if (saveTimer.current) {
          clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }

        void doSave();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doSave]);

  // beforeunload
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };

    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [isDirty]);

  // cleanup
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  // ── image upload helper ───────────────────────────────────────────────────

  /**
   * Uploads an array of image Files one by one.
   * Shows an italic "Uploading image…" paragraph while each one is in-flight;
   * replaces it with the real <img> node on success, or removes it and shows
   * an error on failure.
   */
  const handleImageFiles = useCallback(
    async (files: File[]) => {
      if (isLocked) return;
      const imageFiles = files.filter((f) =>
        /^image\/(png|jpeg|gif|webp)$/.test(f.type),
      );
      if (!imageFiles.length) return;
      await withImageOperationQueue(async () => {
      if (isLocked) return;
      setImgError("");
      setUploading((n) => n + 1);

      for (const file of imageFiles) {
        try {
          validateMultipartFile(file, "image");
        } catch (error) {
          setImgError(error instanceof Error ? error.message : `Invalid image "${file.name}"`);
          continue;
        }
        const ed = editorRef.current;
        if (!ed) continue;

        // 1. Insert a placeholder so the user sees something immediately
        ed.chain()
          .focus()
          // insert AFTER the selection, so a selected image is never replaced
          .insertContentAt(
            ed.state.selection.to,
            '<p><em class="ne-img-uploading">Uploading image…</em></p>',
          )
          .run();

        try {
          // 2. Upload the file
          let uploaded: { id: number; url: string | null };
          if (file.size > 5 * 1024 * 1024) {
            const multipartFile = await multipart.upload(file, "image");
            uploaded = await uploadImage(file, multipartFile.fileId);
          } else {
            uploaded = await uploadImage(file);
          }
          const { id: fileId, url } = uploaded;

          // 3. Swap the placeholder for the image, followed by an empty line
          const ed3 = editorRef.current;
          if (!ed3) continue;
          let spot: { from: number; to: number } | null = null;
          ed3.state.doc.descendants((node, pos) => {
            if (!spot && node.type.name === "paragraph" && node.textContent === "Uploading image…") {
              spot = { from: pos, to: pos + node.nodeSize };
            }
          });
          ed3
            .chain()
            .focus()
            .insertContentAt(spot ?? ed3.state.selection.to, [
              {
                type: "noteImage",
                attrs: {
                  src: url || null,
                  alt: file.name,
                  "data-file-id": fileId,
                  align: "left",
                  width: null,
                  scanState: url ? "available" : "unavailable",
                },
              },
              { type: "paragraph" }, // the cursor lands here, ready for the next image
            ])
            .run();

          markDirty();
          if (!url) startImageUrlRefresh(ed3, String(fileId));
        } catch (err: any) {
          // Remove the placeholder on failure
          const ed4 = editorRef.current;
          if (ed4) {
            const { tr, doc } = ed4.state;
            doc.descendants((node, pos) => {
              if (node.type.name === "paragraph") {
                const child = node.firstChild;
                if (
                  child &&
                  child.type.name === "text" &&
                  child.text === "Uploading image…"
                ) {
                  tr.delete(pos, pos + node.nodeSize);
                }
              }
            });
            ed4.view.dispatch(tr);
          }
          setImgError(err?.message || `Failed to upload "${file.name}"`);
        }
      }
      });
    },
    [isLocked, markDirty, multipart.upload, startImageUrlRefresh, withImageOperationQueue],
  );

  // "3 / 10" badge while scrolling
  const showPageNumber = (e: React.UIEvent<HTMLDivElement>) => {
    const paper = paperRef.current?.getBoundingClientRect();
    if (!paper?.height) return;
    const body = e.currentTarget.getBoundingClientRect();
    const middle = body.top + body.height / 2 - paper.top;
    const page = Math.floor((middle / paper.height) * pagesRef.current) + 1;
    setScrollPage(Math.min(pagesRef.current, Math.max(1, page)));
    window.clearTimeout(pageTimer.current);
    pageTimer.current = window.setTimeout(() => setScrollPage(null), 1200);
  };

  const handleInsertProfilePhoto = useCallback(async () => {
    if (isLocked || !avatarFileId) return;

    await withImageOperationQueue(async () => {
      if (isLocked || !avatarFileId) return;
      const ed = editorRef.current;
      if (!ed) return;

      setImgError("");
      ed.chain().focus().insertContent(
        '<p><em class="ne-img-uploading">Adding profile photo…</em></p>'
      ).run();

      const removePlaceholder = (target: NonNullable<typeof editorRef.current>) => {
        const { tr, doc } = target.state;
        doc.descendants((node, pos) => {
          if (node.type.name === "paragraph" && node.firstChild?.text === "Adding profile photo…") {
            tr.delete(pos, pos + node.nodeSize);
          }
        });
        target.view.dispatch(tr);
      };

      try {
        const { id: fileId, url } = await attachExistingImage(avatarFileId);
        const activeEditor = editorRef.current;
        if (!activeEditor || activeEditor.isDestroyed) return;

        removePlaceholder(activeEditor);
        activeEditor.chain().focus().insertContent({
          type: "noteImage",
          attrs: {
            src: url || null,
            alt: "Profile photo",
            "data-file-id": fileId,
            align: "left",
            width: null,
            scanState: url ? "available" : "unavailable",
          },
        }).run();

        markDirty();
        if (!url) startImageUrlRefresh(activeEditor, String(fileId));
      } catch (error) {
        const activeEditor = editorRef.current;
        if (activeEditor && !activeEditor.isDestroyed) removePlaceholder(activeEditor);
        setImgError(error instanceof Error ? error.message : "Could not add your profile photo");
      }
    });
  }, [avatarFileId, isLocked, markDirty, startImageUrlRefresh, withImageOperationQueue]);

  // ── drag-and-drop images onto the paper ───────────────────────────────────
  const paperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = paperRef.current;
    if (!el) return;

    const onDragOver = (e: DragEvent) => {
      if (isLocked) return;
      const hasImage = [...(e.dataTransfer?.items ?? [])].some(
        (i) => i.kind === "file" && i.type.startsWith("image/"),
      );
      if (hasImage) {
        e.preventDefault();
        el.classList.add("ne-drop-active");
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (!el.contains(e.relatedTarget as Node)) {
        el.classList.remove("ne-drop-active");
      }
    };
    const onDrop = (e: DragEvent) => {
      el.classList.remove("ne-drop-active");
      if (isLocked) return;
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) =>
        f.type.startsWith("image/"),
      );
      if (!files.length) return;
      e.preventDefault();
      // put the image where it was dropped, not where the cursor was
      const view = editorRef.current?.view;
      const hit = view?.posAtCoords({ left: e.clientX, top: e.clientY });
      if (hit) editorRef.current?.commands.setTextSelection(hit.pos);
      handleImageFiles(files);
    };

    el.addEventListener("dragover", onDragOver);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    return () => {
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
    };
  }, [handleImageFiles, loading, isLocked]); // the paper exists only after loading

  // ── clipboard paste of images ─────────────────────────────────────────────
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isLocked) return;
      if (!editorRef.current?.isFocused) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) =>
        f.type.startsWith("image/"),
      );
      if (!files.length) return;
      e.preventDefault();
      handleImageFiles(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [handleImageFiles]);

  // ── load note ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setLoadError("");

    api<NoteData>(`/notes/${id}`)
      .then((data) => {
        setNote(data);
        setTitle(data.title ?? "");
        titleRef.current = data.title ?? "";
        lastSavedTitle.current = data.title ?? "";

        const html = normalizeLegacy(data.content ?? "");
        const activeEditor = editorRef.current;
        if (activeEditor && !activeEditor.isDestroyed) {
          activeEditor.chain().setMeta("addToHistory", false).setContent(html, { emitUpdate: false }).run();
          lastSavedHtml.current = activeEditor.getHTML();
          startImageUrlsRefresh(activeEditor);
        } else {
          pendingContent.current = html;
        }
        setIsDirty(false);
        setSaveStatus("idle");
      })
      .catch((err: Error) => setLoadError(err.message || "Failed to load note"))
      .finally(() => setLoading(false));
  }, [id, startImageUrlsRefresh]); // editor intentionally excluded; handled below

  // Inject pending content once the editor mounts, then refresh image URLs
  const pendingContent = useRef<string | null>(null);
  useEffect(() => {
    if (editor && !editor.isDestroyed && pendingContent.current !== null) {
      editor.chain().setMeta("addToHistory", false).setContent(pendingContent.current, { emitUpdate: false }).run();
      lastSavedHtml.current = editor.getHTML();
      pendingContent.current = null;
      startImageUrlsRefresh(editor);
    }
  }, [editor, startImageUrlsRefresh]);

  // ── back navigation ───────────────────────────────────────────────────────
  const returnBack = useCallback(() => {
    const from = (location.state as { from?: string } | null)?.from;
    if (window.history.length > 1) {
      navigate(-1);
    } else if (from) {
      navigate(from, { replace: true });
    } else {
      navigate(
        note?.collection_id ? `/notes?folder=${note.collection_id}` : "/notes",
        { replace: true },
      );
    }
  }, [location.state, navigate, note?.collection_id]);

  const makePdf = async () => {
    if (!id || !paperRef.current) return false;
    if (!(await doSave())) return false;
    setPdfBusy(true);
    setImgError("");
    try {
      editorRef.current?.commands.blur();
      await savePdf(id, paperRef.current, pagesRef.current);
      pdfStale.current = false;
      return true;
    } catch (error) {
      setImgError(error instanceof Error ? error.message : "Could not create the PDF");
      return false;
    } finally {
      setPdfBusy(false);
    }
  };

  // uploaded PDF opened with "Write": fill the editor with its text the first time
  const writeMode = Boolean((location.state as { write?: boolean } | null)?.write);
  const [importing, setImporting] = useState(false);
  const imported = useRef(false);
  useEffect(() => {
    if (loading || !editor || !writeMode || !note?.file_url || String(note.id) !== id) return;
    if (imported.current || note.content) return;
    imported.current = true;
    setImporting(true);
    editor.setEditable(false, false);
    pdfToHtml(note.id)
      .then((html) => { if (!editor.isDestroyed) editor.commands.setContent(html, { emitUpdate: true }); })
      .catch((error) => setImgError(error instanceof Error ? error.message : "Could not read the PDF"))
      .finally(() => {
        setImporting(false);
        if (!editor.isDestroyed) editor.setEditable(!isLocked, false);
      });
  }, [loading, editor, writeMode, note]);

  const readPdf = async () => {
    if (note?.file_url) { // uploaded PDF: Read shows the original file
      if (await doSave()) await openNoteFile(note.id).catch((error) => setImgError(error.message));
      return;
    }
    if (await makePdf()) await openNotePdf(id!, titleRef.current);
  };

  // "Read" pressed in the list before a fresh PDF existed
  const autoRead = useRef(Boolean((location.state as { autoRead?: boolean } | null)?.autoRead));
  useEffect(() => {
    if (loading || !editor || !autoRead.current) return;
    const timer = setTimeout(() => { autoRead.current = false; void readPdf(); }, 1500);
    return () => clearTimeout(timer);
  }, [loading, editor]);

  // Sharing from a DM: make the PDF, then return to the chat
  const autoPdf = useRef(Boolean((location.state as { autoPdf?: boolean } | null)?.autoPdf));
  useEffect(() => {
    if (loading || !editor || !autoPdf.current) return;
    const timer = setTimeout(async () => {
      autoPdf.current = false;
      const from = (location.state as { from?: string } | null)?.from;
      if ((await makePdf()) && from) navigate(from, { replace: true });
    }, 1500);
    return () => clearTimeout(timer);
  }, [loading, editor]);

  const goBack = async () => {
    if (pdfBusy) return;
    if (pdfStale.current && !note?.file_url) {
      if (!(await doSave())) return;
      const copy = paperRef.current?.cloneNode(true) as HTMLElement | undefined;
      if (id && copy) {
        // make the PDF from an off-screen copy, so leaving doesn't wait for it
        Object.assign(copy.style, { position: "fixed", left: "-10000px", top: "0" });
        copy.inert = true;
        document.body.appendChild(copy);
        const total = pagesRef.current;
        pdfStale.current = false;
        setTimeout(() => {
          void savePdf(id, copy, total)
            .catch((error) => console.warn("Could not save the PDF", error))
            .finally(() => copy.remove());
        }, 400); // let the notes page appear first
      }
    }
    if (isDirty) {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }

      const saved = await doSave();

      // Stay in the editor if saving failed.
      if (!saved) return;
    }

    returnBack();
  };
  // ─────────────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button
            type="button"
            className="ne-back-btn"
            onClick={returnBack}
            aria-label="Go back"
          >
            ‹
          </button>
        </div>
        <Skeleton />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button
            type="button"
            className="ne-back-btn"
            onClick={returnBack}
            aria-label="Go back"
          >
            ‹
          </button>
        </div>
        <div className="ne-error-state">
          <span style={{ fontSize: 52 }}>⚠️</span>
          <h2 style={{ margin: 0, color: "var(--ink)" }}>
            Couldn't load this note
          </h2>
          <p style={{ opacity: 0.8, color: "var(--ink)" }}>{loadError}</p>
          <button className="pill" onClick={returnBack}>
            ← Go Back
          </button>
        </div>
      </div>
    );
  }

  if (note?.file_url && !writeMode) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button
            type="button"
            className="ne-back-btn"
            onClick={goBack}
            aria-label="Go back"
          >
            ‹
          </button>
          <span
            style={{
              fontWeight: 800,
              fontSize: 17,
              color: "var(--ink)",
              flex: 1,
            }}
          >
            {note.title}
          </span>
        </div>
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 16,
          }}
        >
          <span style={{ fontSize: 56 }}>📄</span>
          <p style={{ fontWeight: 700, fontSize: 17, color: "var(--ink)" }}>
            {note.file_name ?? "Attached document"}
          </p>
                    <button
            type="button"
            className="pill"
            onMouseEnter={() => prefetchNoteFile(note.id)}
            onClick={() => {
              void openNoteFile(note.id).catch(() =>
                viewFile({
                  url: note.file_url!,
                  name: note.file_name || note.title || "Study Note.pdf",
                  mime: note.file_mime || "application/pdf",
                  canEdit: true,
                }),
              );
            }}
          >
            Open &amp; Read PDF
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ne-page">
      {/* Header */}
      <div className="ne-header">
        <button
          type="button"
          className="ne-back-btn"
          onClick={goBack}
          aria-label="Go back"
        >
          ‹
        </button>

        <input
          type="text"
          className="ne-title-input"
          value={title}
          onChange={handleTitleChange}
          placeholder="Untitled Note"
          aria-label="Note title"
          maxLength={150}
          readOnly={isLocked}
          title={
            isLocked
              ? "Note is locked. Click the lock icon to edit."
              : undefined
          }
        />

        {/* Canva-style Lock Button */}
        <button
          type="button"
          className={`ne-lock-btn ${isLocked ? "locked" : ""}`}
          onClick={toggleLock}
          title={
            isLocked
              ? "Note is locked. Click to unlock and write"
              : "Lock note to prevent editing"
          }
          aria-label={isLocked ? "Unlock note" : "Lock note"}
          aria-pressed={isLocked}
        >
          {isLocked ? (
            <>
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <span>Locked</span>
            </>
          ) : (
            <>
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 9.9-1" />
              </svg>
              <span>Lock</span>
            </>
          )}
        </button>

        <button type="button" className="ne-lock-btn" onClick={readPdf} disabled={pdfBusy}>
          {pdfBusy ? "Saving PDF…" : "Read"}
        </button>

        {saveStatus !== "idle" && (
          <span
            className={`ne-save-status ${saveStatus}`}
            onClick={saveStatus === "error" ? doSave : undefined}
            role={saveStatus === "error" ? "button" : undefined}
            title={saveStatus === "error" ? "Click to retry saving" : undefined}
          >
            {saveStatus === "saving" && <span>● Saving<Dots /></span>}
            {saveStatus === "saved" && "✓ Saved"}
            {saveStatus === "error" && "⚠ Failed – Retry"}
          </span>
        )}
      </div>

      {/* Toolbar — receives image upload callback */}
      <div className={isLocked ? "ne-locked-tools" : ""}>
        <NoteToolbar
          editor={editor}
          zoom={zoom}
          onZoom={changeZoom}
          onImageUpload={isLocked ? undefined : handleImageFiles}
          onInsertProfilePhoto={isLocked || !avatarFileId ? undefined : handleInsertProfilePhoto}
        />
      </div>

      {/* Image upload error toast */}
      {imgError && (
        <div className="ne-img-upload-error" role="alert">
          <span>⚠ {imgError}</span>
          <button
            type="button"
            className="ne-img-error-close"
            onClick={() => setImgError("")}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        disabled={isLocked}
        onCancel={() => { void multipart.cancel().catch(error => setImgError(error instanceof Error ? error.message : "Could not cancel image upload")); }}
      />

            {/* Editor body — also the drag-drop target */}
      {importing && (
        <div className="ne-upload-toast" role="status">
          <span className="ne-spinner" aria-hidden="true" />
          Opening PDF text…
        </div>
      )}
      {scrollPage !== null && (
        <div className="ne-page-badge">{scrollPage} / {pages}</div>
      )}

      <div className="ne-body" onScroll={showPageNumber}>
        <div className="ne-layout">
          <div className="ne-tools-dock">
            {!isLocked && <NoteTableSideTools editor={editor} />}
            {editor && !isLocked && <NoteTableMenu editor={editor} />}
          </div>
          <div
            ref={paperRef}
            className={`ne-paper ne-sheet ${isLocked ? "is-locked" : ""}`}
            style={{ zoom, minHeight: pages * (PAGE.height + PAGE.gap) - PAGE.gap }}
          >
            {Array.from({ length: pages }, (_, i) => (
              <div
                key={i}
                className="ne-page-bg"
                style={{
                  top: i * (PAGE.height + PAGE.gap),
                  ...paperStyle(note?.paper ?? "plain", note?.color ?? "white"),
                }}
              />
            ))}
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
    </div>
  );
}