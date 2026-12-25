import { config } from "../../../package.json";
import { VirtualizedTableHelper } from "zotero-plugin-toolkit";
import { PluginCEBase } from "../base";
import TreeModel = require("tree-model");
import { waitUtilAsync } from "../../utils/wait";
import { embedKatexFonts } from "../../modules/editor/katexCSS";

const CSS_ROOT = `chrome://${config.addonRef}/content/lib/css/`;
const styledDocuments = new WeakSet<Document>();
let katexSheet: Promise<string> | undefined;

/**
 * The preview holds note content, so it is an unprivileged page, and Zotero
 * refuses it any <link> or font from a chrome: address. The sheets are attached
 * from this side instead, with KaTeX's fonts embedded. They stay when the page's
 * content is replaced.
 */
async function loadStyleSheets(win: Window) {
  if (styledDocuments.has(win.document)) {
    return;
  }
  styledDocuments.add(win.document);
  const { windowUtils } = win as any;
  const load = (uri: string) =>
    windowUtils.loadSheetUsingURIString(uri, windowUtils.AUTHOR_SHEET);
  load("chrome://zotero-platform/content/zotero.css");
  load(`${CSS_ROOT}github-markdown.css`);
  try {
    katexSheet ??= getKatexSheet();
    load(await katexSheet);
  } catch (e) {
    // Closed while loading, or a missing file: formulas stay unstyled
    ztoolkit.log("Link preview: KaTeX styles not loaded", e);
  }
}

async function getKatexSheet() {
  const css = await (await fetch(`${CSS_ROOT}katex.min.css`)).text();
  const embedded = await embedKatexFonts(
    css,
    async (path) =>
      new Uint8Array(await (await fetch(CSS_ROOT + path)).arrayBuffer()),
  );
  return `data:text/css;charset=utf-8,${encodeURIComponent(embedded)}`;
}

export class NotePreview extends PluginCEBase {
  _item?: Zotero.Item;
  noteOutlineView!: VirtualizedTableHelper;
  noteOutline: TreeModel.Node<NoteNodeData>[] = [];

  get content() {
    return MozXULElement.parseXULToFragment(`
<linkset>
  <html:link
    rel="stylesheet"
    href="chrome://${config.addonRef}/content/styles/linkCreator/notePreview.css"
  ></html:link>
</linkset>
<hbox class="toolbar">
  <hbox class="toolbar-start"></hbox>
  <hbox class="toolbar-middle"></hbox>
  <hbox class="toolbar-end"></hbox>
</hbox>
<vbox id="bn-note-preview-content" class="container">
  <iframe
    id="bn-note-preview"
    class="container"
    type="content"
  ></iframe>
</vbox>
`);
  }

  async init() {}

  async render(options: { before: string; middle: string; after: string }) {
    const iframe = this.querySelector("#bn-note-preview") as HTMLIFrameElement;

    const activeElement = document.activeElement as HTMLElement;

    loadStyleSheets(iframe.contentWindow!);
    iframe!.contentDocument!.documentElement.innerHTML = `<html>
    <head>
      <title></title>
      <style>
        html {
          color-scheme: light dark;
          background: var(--material-sidepane);
        }
        body {
          overflow-x: clip;
        }
        #inserted {
          border: var(--material-border);
          box-shadow: 0 2px 5px color-mix(in srgb, var(--material-background) 15%, transparent);
          border-radius: 4px;
          background: var(--material-background);
          padding: 10px;
          transition: all 0.3s ease;
        }
        #inserted:hover {
          box-shadow: 0 5px 15px color-mix(in srgb, var(--material-background) 20%, transparent);
          background: var(--color-background50);
        }
      </style>
    </head>
    <body>
      <div>${options.before}</div>
      <div id="inserted">${options.middle}</div>
      <div>${options.after}</div>
    </body>
  </html>
  `;
    activeElement?.focus();
    await waitUtilAsync(
      () => iframe.contentDocument?.readyState === "complete",
    );

    // Scroll the inserted section into the center of the iframe
    const inserted = iframe.contentDocument?.getElementById("inserted");
    if (inserted) {
      const rect = inserted.getBoundingClientRect();
      const container = inserted.parentElement!;
      container.scrollTo({
        top:
          container.scrollTop +
          rect.top -
          container.clientHeight / 2 +
          rect.height,
        behavior: "smooth",
      });
    }
  }
}
