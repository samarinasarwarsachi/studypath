// Adds a "Copy" button to the corner of every code block.
import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

export const CodeCopy = Extension.create({
  name: "codeCopy",
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      nodeViews: {
        codeBlock: () => {
          const dom = document.createElement("div");
          dom.className = "ne-code";
          const button = document.createElement("button");
          button.type = "button";
          button.className = "ne-code-copy";
          button.contentEditable = "false";
          button.textContent = "Copy";
          const pre = document.createElement("pre");
          const code = document.createElement("code");
          pre.appendChild(code);
          dom.append(button, pre);
          button.onclick = async () => {
            try {
              await navigator.clipboard.writeText(code.textContent ?? "");
              button.textContent = "Copied ✓";
            } catch {
              button.textContent = "Copy failed";
            }
            window.setTimeout(() => { button.textContent = "Copy"; }, 1500);
          };
          return {
            dom,
            contentDOM: code,
            stopEvent: (e) => e.target === button,
            ignoreMutation: (m) => m.type !== "selection" && !code.contains(m.target),
          };
        },
      },
    },
  })],
});