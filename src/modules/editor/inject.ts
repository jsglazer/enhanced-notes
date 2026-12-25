import { getPref } from "../../utils/prefs";
import { getFileContent } from "../../utils/str";
import { scopeKatexCSS } from "./katexCSS";

export async function injectEditorScripts(win: Window) {
  ztoolkit.UI.appendElement(
    {
      tag: "script",
      id: "enhanced-notes-script",
      properties: {
        innerHTML: await getFileContent(
          rootURI + "chrome/content/scripts/editorScript.js",
        ),
      },
      ignoreIfExists: true,
    },
    win.document.head,
  );
}

// U21 injected KaTeX's stylesheet here for the math preview plugin. Removed in
// U24: the note editor is `resource://zotero/note-editor/editor.html`, and
// resource: content may not link to chrome:, so the <link> was refused every
// time —
//   "Security Error: Content at resource://zotero/note-editor/editor.html may
//    not load or link to chrome://enhancednotes/content/lib/css/katex.min.css."
// Zotero's own `note-editor/editor.css` bundles a KaTeX stylesheet, fonts
// included, but an older one whose class names no longer match ours. So the
// rules (not the fonts) of the plugin's katex.min.css are inlined below. The
// chrome pages (template editor, print template) load the same file with a normal
// <link>; the link-creator preview is not one, see `notePreview.ts`.

export async function injectEditorCSS(win: Window) {
  const katexCSS = scopeKatexCSS(
    await getFileContent(rootURI + "chrome/content/lib/css/katex.min.css"),
  );
  const editorCSS = await getFileContent(
    rootURI + "chrome/content/styles/editor.css",
  );
  const baseCSS = `${katexCSS}\n\n${editorCSS}`;
  // The user's CSS goes in the SAME <style>, after the plugin's own rules, so
  // it always wins on equal specificity. It cannot be a second <style> element:
  // this one is injected with `removeIfExists`, so a re-inject (the font-size
  // observer) would move it back to the end of <head> and silently flip the
  // cascade order.
  const customCSS = getPref("editor.customCSS") as string;
  const css = customCSS?.trim()
    ? `${baseCSS}\n\n/* ---- User custom CSS (extensions.zotero.EnhancedNotes.editor.customCSS) ---- */\n${customCSS}`
    : baseCSS;
  ztoolkit.UI.appendElement(
    {
      tag: "style",
      id: "enhanced-notes-style",
      properties: {
        innerHTML: css,
      },
      removeIfExists: true,
    },
    win.document.head,
  );
}
