import { config } from "../../package.json";
import { GENERATED_HEADER_KEYS } from "./meta";
import { unified } from "unified";
import rehypeParse from "rehype-parse";
import { toHtml } from "hast-util-to-html";
import { toText } from "hast-util-to-text";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
// visit may push nodes twice, use new Array(...new Set(nodes))
// if the you want to process nodes outside visit
import { visit } from "unist-util-visit";
import rehypeFormat from "rehype-format";
import { h } from "hastscript";
import * as YAML from "yaml";

import { Root as HRoot } from "hast";
import { Root as MRoot } from "mdast";
import { fileExists, formatPath, jointPath, randomString } from "./str";
import {
  copyEmbeddedImagesInHTML,
  importImageToNote,
  renderNoteHTML,
} from "./note";
import {
  getLinkedNotesRecursively,
  getNoteLink,
  getNoteLinkParams,
} from "./link";
import { parseAnnotationHTML } from "./annotation";
import { isInsideAny } from "./paths";
import { getPref } from "./prefs";
import { showHint, showHintWithLink } from "./hint";
import { wait } from "zotero-plugin-toolkit";
import { handlers } from "../extras/convertWorker/main";
import { Change } from "diff";
import { createLazyServer } from "./lazyServer";
import { WorkerRpc } from "./workerRpc";

export {
  md2note,
  note2md,
  buildExportHeader,
  note2noteDiff,
  note2link,
  link2note,
  link2params,
  link2html,
  md2html,
  html2md,
  annotations2html,
  note2html,
  note2latex,
  content2diff,
  closeConvertServer,
};

const convertServer = createLazyServer(
  () =>
    new WorkerRpc<typeof handlers>(
      `chrome://${config.addonRef}/content/scripts/convertWorker.js`,
      { name: "convertWorker" },
    ),
);
const getConvertServer = convertServer.get;
const closeConvertServer = convertServer.close;

async function note2rehype(
  ...args: Parameters<(typeof handlers)["note2rehype"]>
) {
  const server = await getConvertServer();
  return await server.proxy.note2rehype(...args);
}

async function rehype2remark(
  ...args: Parameters<(typeof handlers)["rehype2remark"]>
) {
  const server = await getConvertServer();
  return await server.proxy.rehype2remark(...args);
}

async function rehype2note(
  ...args: Parameters<(typeof handlers)["rehype2note"]>
) {
  const server = await getConvertServer();
  return await server.proxy.rehype2note(...args);
}

async function remark2rehype(
  ...args: Parameters<(typeof handlers)["remark2rehype"]>
) {
  const server = await getConvertServer();
  return await server.proxy.remark2rehype(...args);
}

async function md2remark(...args: Parameters<(typeof handlers)["md2remark"]>) {
  const server = await getConvertServer();
  return await server.proxy.md2remark(...args);
}

async function remark2md(...args: Parameters<(typeof handlers)["remark2md"]>) {
  const server = await getConvertServer();
  return await server.proxy.remark2md(...args);
}

async function remark2latex(
  ...args: Parameters<(typeof handlers)["remark2latex"]>
) {
  const server = await getConvertServer();
  return await server.proxy.remark2latex(...args);
}

async function md2html(...args: Parameters<(typeof handlers)["md2html"]>) {
  const server = await getConvertServer();
  return await server.proxy.md2html(...args);
}

/**
 * Build the export front-matter header object for a note. Replaces the legacy
 * `[ExportMDFileHeaderV2]` JS-eval template (U4): a JSON data structure is a
 * poor fit for a text templater, so this is a plain function. Returns the same
 * shape the template produced — `{ tags, parent, collections, CitationKey? }`.
 */
async function buildExportHeader(
  noteItem: Zotero.Item,
): Promise<Record<string, any>> {
  const header: Record<string, any> = {};
  header.tags = noteItem.getTags().map((t) => t.tag);
  header.parent = noteItem.parentItem
    ? (noteItem.parentItem.getField("title") as string) || ""
    : "";
  try {
    const cols = await Zotero.Collections.getCollectionsContainingItems([
      (noteItem.parentItem || noteItem).id,
    ]);
    header.collections = cols.map(
      (c) => (c as unknown as { name: string }).name,
    );
  } catch (e) {
    header.collections = [];
  }
  try {
    const parentItem = noteItem.parentItem;
    if (parentItem) {
      const bbtKey = (Zotero as any).BetterBibTeX?.KeyManager?.get(
        parentItem.id,
      )?.citationKey;
      if (bbtKey) {
        header.CitationKey = bbtKey;
      }
    }
  } catch (e) {
    // BBT unavailable — omit CitationKey (matches legacy).
  }
  return header;
}

/** Strip the outer `<div data-schema-version>` wrapper, as `getNoteStatus` does. */
function unwrapNoteHTML(html: string) {
  const meta = html.match(/^<div[^>]*>/);
  if (!meta || !html.endsWith("</div>")) {
    return html;
  }
  return html.substring(meta[0].length, html.length - "</div>".length);
}

async function note2md(
  noteItem: Zotero.Item,
  dir: string,
  options: {
    keepNoteLink?: boolean;
    withYAMLHeader?: boolean;
    cachedYAMLHeader?: Record<string, any>;
    skipSavingImages?: boolean;
    // U26: convert this HTML instead of the note's saved copy — the "View as
    // Markdown" pane passes the editor's live, possibly unsaved content.
    noteHTML?: string;
  } = {},
) {
  const content =
    options.noteHTML !== undefined
      ? unwrapNoteHTML(options.noteHTML)
      : addon.api.sync.getNoteStatus(noteItem.id)!.content;
  const rehype = await note2rehype(content);
  processN2MRehypeHighlightNodes(
    getN2MRehypeHighlightNodes(rehype as HRoot),
    NodeMode.direct,
  );
  processN2MRehypeCitationNodes(
    getN2MRehypeCitationNodes(rehype as HRoot),
    NodeMode.direct,
  );
  await processN2MRehypeNoteLinkNodes(
    getN2MRehypeNoteLinkNodes(rehype),
    dir,
    options.keepNoteLink ? NodeMode.default : NodeMode.direct,
  );
  await processN2MRehypeImageNodes(
    getN2MRehypeImageNodes(rehype),
    noteItem.libraryID,
    jointPath(dir, getPref("syncAttachmentFolder") as string),
    options.skipSavingImages,
    false,
    NodeMode.direct,
  );
  const remark = await rehype2remark(rehype as HRoot);
  if (!remark) {
    throw new Error("Parsing Error: Rehype2Remark");
  }
  let md = await remark2md(remark as MRoot);
  try {
    // Render the Liquid content template; a non-Liquid template or a failed
    // render leaves `md` untouched (the floor).
    md =
      (await addon.api.template.runLiquidIfLiquid("[ExportMDFileContent]", {
        mdContent: md,
        now: new Date(),
      })) ?? md;
  } catch (e) {
    ztoolkit.log(e);
  }

  if (options.withYAMLHeader) {
    let header = {} as Record<string, any>;
    try {
      // U4: header is built by a dedicated function, not the legacy JS template
      // (JSON output is a poor fit for the text engine). Same shape as before.
      header = await buildExportHeader(noteItem);
      const cachedHeader = options.cachedYAMLHeader || {};
      for (const key in cachedHeader) {
        // Generated fields always come from the live note. Previously a cached
        // `itemKey`/`libraryID`/`version` was copied into `header` and then, via
        // the ordered-header loop below, overwrote the freshly computed value —
        // so the file kept an ever-stale `version` and every compare reported
        // "note ahead". `$`-prefixed keys are the pre-1.0.5 spelling of the same
        // generated fields and are dropped for the same reason.
        const bare = key.startsWith("$") ? key.slice(1) : key;
        if (GENERATED_HEADER_KEYS.includes(bare)) {
          // The one carry-over: keep a cached CitationKey when Better BibTeX
          // can't supply a fresh one, so the field doesn't vanish.
          if (bare === "CitationKey" && !header.CitationKey) {
            header.CitationKey = cachedHeader[key];
          }
          continue;
        }
        // Everything else is user-owned (e.g. hand-edited front matter) — the
        // cached value wins so re-export never drops it.
        header[key] = cachedHeader[key];
      }
    } catch (e) {
      ztoolkit.log(e);
    }
    // Build YAML in canonical field order (no $ prefixes)
    const orderedHeader: Record<string, any> = {
      itemKey: noteItem.key,
      CitationKey: header.CitationKey,
      libraryID: noteItem.libraryID,
      version: noteItem.version,
      tags: header.tags,
      parent: header.parent,
      collections: header.collections,
    };
    for (const key of Object.keys(header)) {
      if (!["tags", "parent", "collections"].includes(key)) {
        orderedHeader[key] = header[key];
      }
    }
    // U23: `YAML.stringify` already ends with a newline, so the old template
    // emitted a BLANK LINE before the closing `---`. That is not how Obsidian
    // writes front matter, and its Properties editor silently rewrites the file
    // to canonical form when it touches one — which Zotero then sees as an
    // external edit and answers with another export, so the two kept handing
    // the file back and forth ("modified externally, merging changes
    // automatically"). Emit canonical front matter and there is nothing left to
    // normalise. The body is unaffected, so stored md5/baseMd stay valid.
    const yamlFrontMatter = `---\n${YAML.stringify(orderedHeader).trimEnd()}\n---`;
    md = `${yamlFrontMatter}\n${md}`;
  }
  return md;
}

async function md2note(
  mdStatus: MDStatus,
  noteItem: Zotero.Item,
  options: { isImport?: boolean; automatic?: boolean } = {},
) {
  const remark = await md2remark(mdStatus.content);
  const _rehype = await remark2rehype(remark);
  const _note = await rehype2note(_rehype as HRoot);
  const rehype = await note2rehype(_note);

  // Check if image citation already belongs to note
  processM2NRehypeMetaImageNodes(getM2NRehypeImageNodes(rehype));

  processM2NRehypeHighlightNodes(getM2NRehypeHighlightNodes(rehype));
  await processM2NRehypeCitationNodes(
    getM2NRehypeCitationNodes(rehype),
    options.isImport,
  );
  processM2NRehypeNoteLinkNodes(getM2NRehypeNoteLinkNodes(rehype));
  await processM2NRehypeImageNodes(
    getM2NRehypeImageNodes(rehype),
    noteItem,
    mdStatus.filedir,
    options.isImport,
    // Imports the user didn't start may not reach outside the vault unasked.
    !options.automatic || !!getPref("sync.importExternalImages"),
  );
  const noteContent = await rehype2note(rehype as HRoot);
  return noteContent;
}

async function note2latex(
  noteItem: Zotero.Item,
  dir: string,
  options: {
    keepNoteLink?: boolean;
    withYAMLHeader?: boolean;
    cachedYAMLHeader?: Record<string, any>;
    skipSavingImages?: boolean;
  } = {},
) {
  const noteStatus = addon.api.sync.getNoteStatus(noteItem.id)!;
  const rehype = await note2rehype(noteStatus.content);

  const bibString = await processN2LRehypeCitationNodes(
    getN2MRehypeCitationNodes(rehype as HRoot),
  );
  await processN2LRehypeHeaderNodes(getN2LRehypeHeaderNodes(rehype as HRoot));
  await processN2LRehypeLinkNodes(getN2LRehypeLinkNodes(rehype as HRoot));
  await processN2LRehypeListNodes(getN2LRehypeListNodes(rehype as HRoot));
  await processN2LRehypeTableNodes(getN2LRehypeTableNodes(rehype as HRoot));
  await processN2LRehypeImageNodes(
    getN2MRehypeImageNodes(rehype),
    noteItem.libraryID,
    jointPath(dir, getPref("syncAttachmentFolder") as string),
    options.skipSavingImages,
    false,
    NodeMode.direct,
  );

  const remark = await rehype2remark(rehype as HRoot);
  if (!remark) {
    throw new Error("Parsing Error: Rehype2Remark");
  }
  let latex = await remark2latex(remark as MRoot);
  try {
    latex =
      (await addon.api.template.runLiquidIfLiquid("[ExportLatexFileContent]", {
        latexContent: latex,
        now: new Date(),
      })) ?? latex;
  } catch (e) {
    ztoolkit.log(e);
  }

  return [latex, bibString];
}

async function note2noteDiff(noteItem: Zotero.Item) {
  const noteStatus = addon.api.sync.getNoteStatus(noteItem.id)!;
  const rehype = await note2rehype(noteStatus.content);
  await processM2NRehypeCitationNodes(getM2NRehypeCitationNodes(rehype), true);
  // Parse content like citations
  return await rehype2note(rehype as HRoot);
}

async function content2diff(oldStr: string, newStr: string): Promise<Change[]> {
  const server = await getConvertServer();
  const diff = await server.proxy.content2diff(oldStr, newStr);
  return diff;
}

function note2link(
  noteItem: Zotero.Item,
  options: Parameters<typeof getNoteLink>[1] = {},
) {
  return getNoteLink(noteItem, options);
}

function link2note(link: string) {
  return getNoteLinkParams(link).noteItem;
}

function link2params(link: string) {
  return getNoteLinkParams(link);
}

async function link2html(
  link: string,
  options: {
    noteItem?: Zotero.Item;
    dryRun?: boolean;
    usePosition?: boolean;
  } = {},
) {
  ztoolkit.log(
    "link2html",
    link,
    options.noteItem?.id,
    options.dryRun,
    options.usePosition,
  );
  const linkParams = getNoteLinkParams(link);
  if (!linkParams.noteItem) {
    return "";
  }
  const refIds = getLinkedNotesRecursively(link);
  const refNotes = options.noteItem ? Zotero.Items.get(refIds) : [];
  ztoolkit.log(refIds);
  let html;
  if (options.usePosition) {
    const item = linkParams.noteItem;
    let lineIndex = linkParams.lineIndex;

    if (typeof linkParams.sectionName === "string") {
      const sectionTree = await addon.api.note.getNoteTreeFlattened(item);
      const sectionNode = sectionTree.find(
        (node) => node.model.name.trim() === linkParams.sectionName!.trim(),
      );
      lineIndex = sectionNode?.model.lineIndex;
    }
    html = (await addon.api.note.getLinesInNote(item))
      .slice(lineIndex)
      .join("\n");
  } else {
    html = addon.api.sync.getNoteStatus(linkParams.noteItem.id)?.content || "";
  }
  if (options.dryRun) {
    return await renderNoteHTML(html, refNotes);
  } else {
    return await copyEmbeddedImagesInHTML(
      // Only embed the note content
      html,
      options.noteItem,
      refNotes,
    );
  }
}

async function html2md(html: string) {
  const rehype = await note2rehype(html);
  const remark = await rehype2remark(rehype as HRoot);
  if (!remark) {
    throw new Error("Parsing Error: HTML2MD");
  }
  const md = await remark2md(remark as MRoot);
  return md;
}

function annotations2html(
  annotations: Zotero.Item[],
  options: Parameters<typeof parseAnnotationHTML>[1] = {},
) {
  return parseAnnotationHTML(annotations, options);
}

async function note2html(
  noteItems: Zotero.Item | Zotero.Item[],
  options: {
    targetNoteItem?: Zotero.Item;
    html?: string;
    dryRun?: boolean;
  } = {},
) {
  if (!Array.isArray(noteItems)) {
    noteItems = [noteItems];
  }
  const { targetNoteItem, dryRun } = options;
  let html = options.html;
  if (!html) {
    html = noteItems.map((item) => item.getNote()).join("\n");
  }
  if (!dryRun && targetNoteItem?.isNote()) {
    const str = await copyEmbeddedImagesInHTML(html, targetNoteItem, noteItems);
    return str;
  }
  return await renderNoteHTML(html, noteItems);
}

async function rehype2rehype(rehype: HRoot) {
  return unified()
    .use(rehypeFormat)
    .run(rehype as any);
}

function replace(targetNode: any, sourceNode: any) {
  targetNode.type = sourceNode.type;
  targetNode.tagName = sourceNode.tagName;
  targetNode.properties = sourceNode.properties;
  targetNode.value = sourceNode.value;
  targetNode.children = sourceNode.children;
}

function getN2MRehypeHighlightNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      node.properties?.className?.includes("highlight"),
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getN2MRehypeCitationNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      node.properties?.className?.includes("citation"),
    (node) => {
      nodes.push(node);
    },
  );
  return new Array(...new Set(nodes));
}

function getN2MRehypeNoteLinkNodes(rehype: any) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      node.tagName === "a" &&
      node.properties?.href &&
      /zotero:\/\/note\/\w+\/\w+\//.test(node.properties?.href),
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getN2MRehypeImageNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      node.tagName === "img" &&
      node.properties?.dataAttachmentKey,
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function processN2MRehypeHighlightNodes(
  nodes: string | any[],
  mode: NodeMode = NodeMode.default,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    let annotation;
    try {
      annotation = JSON.parse(
        decodeURIComponent(node.properties.dataAnnotation),
      );
    } catch (e) {
      continue;
    }
    if (!annotation) {
      continue;
    }
    // annotation.uri was used before note-editor v4
    const uri = annotation.attachmentURI || annotation.uri;
    const position = annotation.position;

    if (typeof uri === "string" && typeof position === "object") {
      let openURI;
      const uriParts = uri.split("/");
      const libraryType = uriParts[3];
      const key = uriParts[uriParts.length - 1];
      if (libraryType === "users") {
        openURI = "zotero://open/library/items/" + key;
      }
      // groups
      else {
        const groupID = uriParts[4];
        openURI = "zotero://open/groups/" + groupID + "/items/" + key;
      }

      openURI +=
        "?page=" +
        (position.pageIndex + 1) +
        (annotation.annotationKey
          ? "&annotation=" + annotation.annotationKey
          : "");

      let newNode = h("span", [
        h(node.tagName, node.properties, node.children),
        h("span", " ("),
        h("a", { href: openURI }, ["pdf"]),
        h("span", ") "),
      ]);
      const annotKey =
        annotation.annotationKey ||
        randomString(
          8,
          Zotero.Utilities.Internal.md5(node.properties.dataAnnotation),
          Zotero.Utilities.allowedKeyChars,
        );

      if (mode === NodeMode.wrap) {
        newNode.children.splice(0, 0, h("wrapperleft", `annot:${annotKey}`));
        newNode.children.push(h("wrapperright", `annot:${annotKey}`));
      } else if (mode === NodeMode.replace) {
        newNode = h("placeholder", `annot:${annotKey}`);
      } else if (mode === NodeMode.direct) {
        const newChild = h("span") as any;
        replace(newChild, node);
        newChild.children = [h("a", { href: openURI }, node.children)];
        newChild.properties.ztype = "zhighlight";
        newNode = h("zhighlight", [newChild]);
      }
      replace(node, newNode);
    }
  }
}

function processN2MRehypeCitationNodes(
  nodes: string | any[],
  mode: NodeMode = NodeMode.default,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    let citation;
    try {
      citation = JSON.parse(decodeURIComponent(node.properties.dataCitation));
    } catch (e) {
      continue;
    }
    if (!citation?.citationItems?.length) {
      continue;
    }

    const uris: any[] = [];
    for (const citationItem of citation.citationItems) {
      const uri = citationItem.uris[0];
      if (typeof uri === "string") {
        const uriParts = uri.split("/");
        const libraryType = uriParts[3];
        const key = uriParts[uriParts.length - 1];
        if (libraryType === "users") {
          uris.push("zotero://select/library/items/" + key);
        }
        // groups
        else {
          const groupID = uriParts[4];
          uris.push("zotero://select/groups/" + groupID + "/items/" + key);
        }
      }
    }

    let childNodes: any[] = [];

    visit(
      node,
      (_n: any) => _n.properties?.className?.includes("citation-item"),
      (_n: any) => {
        return childNodes?.push(_n);
      },
    );

    // For unknown reasons, the element will be duplicated. Remove them.
    childNodes = new Array(...new Set(childNodes));

    // Fallback to pre v5 note-editor schema that was serializing citations as plain text i.e.:
    // <span class="citation" data-citation="...">(Jang et al., 2005, p. 14; Kongsgaard et al., 2009, p. 790)</span>
    if (!childNodes.length) {
      childNodes = toText(node).slice(1, -1).split("; ");
    }

    let newNode = h("span", node.properties, [
      { type: "text", value: "(" },
      ...childNodes.map((child, i) => {
        if (!child) {
          return h("text", "");
        }
        const newNode = h("span");
        replace(newNode, child);
        newNode.children = [h("a", { href: uris[i] }, child.children)];
        return newNode;
      }),
      { type: "text", value: ")" },
    ]);
    const citationKey = randomString(
      8,
      Zotero.Utilities.Internal.md5(node.properties.dataCitation),
      Zotero.Utilities.allowedKeyChars,
    );
    if (mode === NodeMode.wrap) {
      newNode.children.splice(0, 0, h("wrapperleft", `cite:${citationKey}`));
      newNode.children.push(h("wrapperright", `cite:${citationKey}`));
    } else if (mode === NodeMode.replace) {
      newNode = h("placeholder", `cite:${citationKey}`);
    } else if (mode === NodeMode.direct) {
      const newChild = h("span") as any;
      replace(newChild, newNode);
      newChild.properties.ztype = "zcitation";
      newNode = h("zcitation", [newChild]);
    }
    replace(node, newNode);
  }
}

async function processN2MRehypeNoteLinkNodes(
  nodes: string | any[],
  dir: string,
  mode: NodeMode = NodeMode.default,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    const linkParam = getNoteLinkParams(node.properties.href);
    if (!linkParam.noteItem) {
      continue;
    }
    const link =
      mode === NodeMode.default ||
      !addon.api.sync.isSyncNote(linkParam.noteItem.id)
        ? node.properties.href
        : // The linked note's actual file; the template may name it differently now.
          `./${
            addon.api.sync.getSyncStatus(linkParam.noteItem.id).filename ||
            (await addon.api.sync.getMDFileName(linkParam.noteItem.id, dir))
          }`;
    const linkKey = randomString(
      8,
      Zotero.Utilities.Internal.md5(node.properties.href),
      Zotero.Utilities.allowedKeyChars,
    );
    if (mode === NodeMode.wrap) {
      const newNode = h("span", [
        h("wrapperleft", `note:${linkKey}`),
        h(
          node.tagName,
          Object.assign(node.properties, { href: link }),
          node.children,
        ),
        h("wrapperright", `note:${linkKey}`),
      ]);
      replace(node, newNode);
    } else if (mode === NodeMode.replace) {
      const newNode = h("placeholder", `note:${linkKey}`);
      replace(node, newNode);
    } else if (mode === NodeMode.direct || mode === NodeMode.default) {
      const newChild = h("a", node.properties, node.children) as any;
      newChild.properties.zhref = node.properties.href;
      newChild.properties.href = link;
      newChild.properties.ztype = "znotelink";
      // required for obsidian compatibility
      if (!newChild.properties.className?.includes("internal-link")) {
        if (!newChild.properties.className) {
          newChild.properties.className = [];
        }
        newChild.properties.className.push("internal-link");
      }
      const newNode = h("znotelink", [newChild]);
      replace(node, newNode);
    }
  }
}

async function processN2MRehypeImageNodes(
  nodes: string | any[],
  libraryID: number,
  dir: string,
  skipSavingImages: boolean = false,
  absolutePath: boolean = false,
  mode: NodeMode = NodeMode.default,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    const imgKey = node.properties.dataAttachmentKey;
    const width = node.properties.width;

    const attachmentItem = (await Zotero.Items.getByLibraryAndKeyAsync(
      libraryID,
      imgKey,
    )) as Zotero.Item;
    if (!attachmentItem) {
      continue;
    }

    const oldFile = String(await attachmentItem.getFilePathAsync());
    const ext = oldFile.split(".").pop();
    const newAbsPath = formatPath(`${dir}/${imgKey}.${ext}`);
    let newFile = oldFile;
    try {
      // Don't overwrite
      if (skipSavingImages || (await fileExists(newAbsPath))) {
        newFile = newAbsPath;
      } else {
        newFile = (await Zotero.File.copyToUnique(oldFile, newAbsPath)).path;
      }
      newFile = formatPath(
        absolutePath
          ? newFile
          : jointPath(
              getPref("syncAttachmentFolder") as string,
              PathUtils.split(newFile).pop() || "",
            ),
      );
    } catch (e) {
      ztoolkit.log(e);
    }

    node.properties.src = newFile ? newFile : oldFile;
    // If on Windows, convert path to Unix style
    if (Zotero.isWin) {
      node.properties.src = Zotero.File.normalizeToUnix(node.properties.src);
    }

    if (mode === NodeMode.direct) {
      const newChild = h("span") as any;
      replace(newChild, node);
      newChild.properties.ztype = "zimage";
      // const newNode = h("zimage", [newChild]);
      // replace(node, newNode);
      node.properties.alt = toHtml(newChild);
      if (width) {
        node.properties.alt = `${node.properties.alt} | ${width}`;
      }
    }
  }
}

function getM2NRehypeAnnotationNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) => node.type === "element" && node.properties?.dataAnnotation,
    (node: any) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getM2NRehypeHighlightNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" && node.properties?.ztype === "zhighlight",
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getM2NRehypeCitationNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      (node.properties?.ztype === "zcitation" || node.properties?.dataCitation),
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getM2NRehypeNoteLinkNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" && node.properties?.ztype === "znotelink",
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function getM2NRehypeImageNodes(rehype: any) {
  const nodes: any[] = [];
  visit(
    rehype,
    (node: any) => node.type === "element" && node.tagName === "img",
    (node) => nodes.push(node),
  );
  return new Array(...new Set(nodes));
}

function processM2NRehypeMetaImageNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }

  for (const node of nodes) {
    const alt = node.properties.alt as string;
    if (/zimage/.test(alt)) {
      // If alt.split("|")[last] can be parsed to number, it's width
      const width = Number(alt.split("|").pop() || "");
      let nodeRaw = alt;
      if (width > 0) {
        nodeRaw = alt.split("|").slice(0, -1).join("|");
      }

      const newNode = unified()
        .use(remarkGfm)
        .use(remarkMath)
        .use(rehypeParse, { fragment: true })
        .parse(nodeRaw).children[0] as any;
      if (!newNode) {
        continue;
      }
      newNode.properties.src = node.properties.src;
      if (width > 0) {
        newNode.properties.width = width;
      }
      replace(node, newNode);
    }
  }
}

function processM2NRehypeHighlightNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    // node.children[0] is <a>, its children is the real children
    node.children = node.children[0].children;
    delete node.properties.ztype;
  }
}

async function processM2NRehypeCitationNodes(
  nodes: string | any[],
  isImport: boolean = false,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    let importFailed = false;
    if (isImport) {
      try {
        // {
        //   "citationItems": [
        //     {
        //       "uris": [
        //         "http://zotero.org/users/uid/items/itemkey"
        //       ]
        //     }
        //   ],
        //   "properties": {}
        // }
        const dataCitation = JSON.parse(
          decodeURIComponent(node.properties.dataCitation),
        );
        const ids = dataCitation.citationItems.map((c: { uris: string[] }) =>
          Zotero.URI.getURIItemID(c.uris[0]),
        );
        const html = await addon.api.convert.item2citation(ids, dataCitation);
        if (html) {
          const newNode = await note2rehype(html);
          // root -> p -> span(cite, this is what we actually want)
          replace(node, (newNode.children[0] as any).children[0]);
        } else {
          importFailed = true;
        }
      } catch (e) {
        ztoolkit.log(e);
      }
    }
    if (importFailed || !isImport) {
      visit(
        node,
        (_n: any) => _n.properties?.className?.includes("citation-item"),
        (_n) => {
          _n.children = [{ type: "text", value: toText(_n) }];
        },
      );
      delete node.properties?.ztype;
    }
  }
}

function processM2NRehypeNoteLinkNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    node.properties.href = node.properties.zhref;
    delete node.properties.class;
    delete node.properties.zhref;
    delete node.properties.ztype;
  }
}

/**
 * Folders an automatic import may read images from: the Obsidian vault holding
 * the Markdown file, or just the file's own folder when it is not in a vault,
 * plus every folder that holds a synced note.
 */
async function getLocalImageRoots(fileDir: string): Promise<string[]> {
  const roots = [fileDir];
  for (const id of await addon.api.sync.getSyncNoteIds()) {
    roots.push(addon.api.sync.getSyncStatus(id).path);
  }
  let dir: string | null = fileDir;
  while (dir) {
    if (await fileExists(jointPath(dir, ".obsidian"))) {
      roots.push(dir);
      break;
    }
    dir = PathUtils.parent(dir);
  }
  return roots.filter(Boolean);
}

async function processM2NRehypeImageNodes(
  nodes: any[],
  noteItem: Zotero.Item,
  fileDir: string,
  isImport: boolean = false,
  allowExternal: boolean = true,
) {
  if (!nodes.length || (isImport && !noteItem)) {
    return;
  }
  let localRoots: string[] | undefined;

  let attKeys = [] as string[];
  if (isImport) {
    attKeys = Zotero.Items.get(noteItem.getAttachments()).map(
      (item) => item.key,
    );
  }

  for (const node of nodes) {
    if (isImport) {
      // If image is already an attachment of note, skip import
      if (!attKeys.includes(node.properties.dataAttachmentKey)) {
        // We encode the src in md2remark and decode it here.
        let src: string;
        try {
          src = formatPath(decodeURIComponent(node.properties.src));
        } catch (e) {
          ztoolkit.log("parse image, malformed URL", node.properties.src);
          continue;
        }
        const srcType = (src as string).startsWith("data:")
          ? "b64"
          : (src as string).startsWith("http")
            ? "url"
            : "file";
        // A skipped image keeps its `src`, so it survives the trip back to
        // Markdown unchanged.
        if (srcType === "url" && !allowExternal) {
          ztoolkit.log("parse image, remote image not fetched", src);
          continue;
        }
        if (srcType === "file") {
          if (!PathUtils.isAbsolute(src)) {
            src = jointPath(fileDir, src);
          }
          if (!allowExternal) {
            localRoots ??= await getLocalImageRoots(fileDir);
            // jointPath resolves `..`, which isInsideAny refuses outright.
            if (!isInsideAny(jointPath(src), localRoots)) {
              ztoolkit.log("parse image, outside the vault", src);
              continue;
            }
          }
          if (!(await fileExists(src))) {
            ztoolkit.log("parse image, path invalid", src);
            continue;
          }
        }
        const key = await importImageToNote(noteItem, src, srcType);
        node.properties.dataAttachmentKey = key;
      }
    }
    delete node.properties.src;
    node.properties.ztype && delete node.properties.ztype;
  }
}

function getN2LRehypeHeaderNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      ["h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "span"].includes(
        node.tagName,
      ),
    (node) => {
      nodes.push(node);
    },
  );
  return new Array(...new Set(nodes));
}

function getN2LRehypeLinkNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) => node.type === "element" && node.tagName === "a",
    (node) => {
      nodes.push(node);
    },
  );
  return new Array(...new Set(nodes));
}

function getN2LRehypeListNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) =>
      node.type === "element" &&
      (node.tagName === "ul" || node.tagName === "ol"),
    (node) => {
      nodes.push(node);
    },
  );
  return new Array(...new Set(nodes));
}

function getN2LRehypeTableNodes(rehype: HRoot) {
  const nodes: any[] | null | undefined = [];
  visit(
    rehype,
    (node: any) => node.type === "element" && node.tagName === "table",
    (node) => {
      nodes.push(node);
    },
  );
  return new Array(...new Set(nodes));
}

async function processN2LRehypeCitationNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return "";
  }
  const items: Zotero.Item[] = [];
  const libIdAndCitationKeys: Map<number, Set<string>> = new Map();
  for (const node of nodes) {
    let citation;
    try {
      citation = JSON.parse(decodeURIComponent(node.properties.dataCitation));
    } catch (e) {
      ztoolkit.log("citation parse error: " + e);
      continue;
    }
    if (!citation?.citationItems?.length) {
      ztoolkit.log(citation?.citationItems);
      continue;
    }

    const citationKeys: string[] = [];
    for (const citationItem of citation.citationItems) {
      const uri = citationItem.uris[0];
      if (typeof uri === "string") {
        const uriParts = uri.split("/");
        let libID: number | boolean;
        if (uriParts[3] === "groups") {
          libID = Zotero.Groups.getLibraryIDFromGroupID(Number(uriParts[4]));
        } else {
          libID = Zotero.Libraries.userLibraryID;
        }
        if (!libID) {
          ztoolkit.log(
            "[Bid Export] Library not found, groups ID = " + uriParts[4],
          );
          continue;
        }
        const key = uriParts[uriParts.length - 1];
        const item_ = Zotero.Items.getByLibraryAndKey(libID, key);
        if (!item_) {
          ztoolkit.log("[Bid Export] Item not found, key = " + key);
          continue;
        }
        items.push(item_);
        const citationKey = item_.getField("citationKey");
        if (citationKey === "") {
          ztoolkit.log("[Bid Export] Detect empty citationKey.");
          continue;
        }

        if (!libIdAndCitationKeys.has(libID as number)) {
          libIdAndCitationKeys.set(libID as number, new Set());
        }

        const existingKeys =
          libIdAndCitationKeys.get(libID as number) || new Set();
        existingKeys.add(citationKey);
        libIdAndCitationKeys.set(libID as number, existingKeys);

        citationKeys.push(citationKey);
      }
    }

    node.type = "text";
    node.value = "\\cite{" + citationKeys.join(",") + "}";
  }

  // convert the citation into string using Better BibTex for Zotero
  const bibString = await convertToBibString(libIdAndCitationKeys);
  return bibString;
}

async function convertToBibString(
  libIdAndCitationKeys: Map<number, Set<string>>,
) {
  const BBT = "Better BibTex for Zotero";
  const installedExtensions = await Zotero.getInstalledExtensions();
  const installedAndEnabled = installedExtensions.some(
    (item) => item.includes(BBT) && !item.includes("disabled"),
  );
  if (!installedAndEnabled) {
    ztoolkit.log("Better BibTex for Zotero is not installed.");
    showHint(
      "Export Error: Better BibTex for Zotero is needed for exporting the .bib file. Please install and enable it first.",
    );
    return "";
  }

  const res = await exportToBibtex(libIdAndCitationKeys);
  return res;
}

async function exportToBibtex(
  libCitationMap: Map<number, Set<string>>,
): Promise<string> {
  const port = Services.prefs.getIntPref("extensions.zotero.httpServer.port");

  const promises: Promise<string>[] = [];

  libCitationMap.forEach((citationKeys, libId) => {
    const citationKeysArray = Array.from(citationKeys);

    const data = {
      jsonrpc: "2.0",
      method: "item.export",
      params: [citationKeysArray, "bibtex", libId],
    };

    const promise = fetch(`http://localhost:${port}/better-bibtex/json-rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(data),
    })
      .then((response) => {
        if (!response.ok) {
          ztoolkit.log(
            `[Bib Export] Network response was not ok for libId ${libId}`,
          );
          throw new Error(`Network response was not ok for libId ${libId}`);
        }
        return response.json();
      })
      .then((result) => {
        ztoolkit.log(
          `[Bib Export] Response data for libId ${libId}: ` +
            JSON.stringify(result),
        );
        return "result" in result ? (result.result as string) : "";
      });

    promises.push(promise);
  });

  return Promise.all(promises)
    .then((results) => results.join("\n"))
    .catch((error) => {
      ztoolkit.log("[Bib Export] Fetch error: " + error.message);
      return "[Bib Export] Fetch error: " + error.message;
    });
}

async function processN2LRehypeHeaderNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    let hx = "";
    if (node.tagName === "h1") {
      hx = "\\section{" + getTextFromNode(node) + "}\n";
    } else if (node.tagName === "h2") {
      hx = "\\subsection{" + getTextFromNode(node) + "}\n";
    } else if (node.tagName === "h3") {
      hx = "\\subsubsection{" + getTextFromNode(node) + "}\n";
    } else if (["h4", "h5", "h6"].includes(node.tagName)) {
      hx = "\\textbf{" + getTextFromNode(node) + "}\n";
    } else if (node.tagName === "strong") {
      hx = "\\textbf{" + getTextFromNode(node) + "}";
    } else if (node.tagName === "em") {
      hx = "\\textit{" + getTextFromNode(node) + "}";
    } else if (node.tagName === "span") {
      hx = getTextFromNode(node);
    } else {
      hx = getTextFromNode(node);
    }

    node.type = "text";
    node.value = hx;
  }
}

async function processN2LRehypeLinkNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    node.type = "text";
    node.value = `\\href{${node.properties.href}}{${getTextFromNode(node)}}`;
  }
}

async function processN2LRehypeListNodes(nodes: string | any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    const item_str: string[] = [];
    for (const itemKey in node.children) {
      const itemNode = node.children[itemKey];
      if (itemNode.type === "element" && itemNode.tagName === "li") {
        item_str.push(getTextFromNode(itemNode));
      }
    }

    const join_str = item_str.join("\n\\item");
    let listStr;
    if (node.tagName === "ul") {
      const ulStr = `\\begin{itemize}\n\\item ${join_str} \n\\end{itemize}`;
      listStr = ulStr;
    } else if (node.tagName === "ol") {
      const olStr = `\\begin{enumerate}\n\\item ${join_str} \n\\end{enumerate}`;
      listStr = olStr;
    }

    node.type = "text";
    node.value = listStr;
  }
}

async function processN2LRehypeTableNodes(nodes: any[]) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    if (node.type === "element" && node.tagName === "table") {
      const latexTable = convertHtmlTableToLatex(node.children[1]);
      node.type = "text";
      node.value = latexTable;
    }
  }
}

function convertHtmlTableToLatex(tableNode: any): string {
  let colCount = 0;
  let rowCount = 0;
  const tableData: string[][] = [];

  for (const child of tableNode.children) {
    if (child.type === "element" && child.tagName === "tr") {
      rowCount++;
      const rowData: string[] = [];
      for (const td of child.children) {
        if (
          td.type === "element" &&
          (td.tagName === "td" || td.tagName === "th")
        ) {
          colCount = Math.max(colCount, rowData.length + 1);
          rowData.push(getTextFromNode(td));
        }
      }
      tableData.push(rowData);
    }
  }

  let columnFormat = "|";
  for (let i = 0; i < colCount; i++) {
    columnFormat += "l|"; // Assuming left alignment for all columns
  }

  const latexRows: string[] = [];
  latexRows.push("\\hline");
  for (const row of tableData) {
    const rowContent = row
      .map((cell) => cell.replace(/_/g, "\\_").replace(/&/g, "\\&"))
      .join(" & ");
    latexRows.push(rowContent + " \\\\");
    latexRows.push("\\hline");
  }

  const latexTableStr = `\\begin{table}[htbp]\n\\centering\n\\caption{Caption}\n\\label{tab:simple_table}\n\\begin{tabular}{${columnFormat}}
${latexRows.join("\n")}
\\end{tabular}\n\\end{table}`;

  return latexTableStr;
}

function getTextFromNode(node: any): string {
  let text = "";
  for (const child of node.children) {
    if (child.type === "text") {
      text += child.value === "\n " ? "" : child.value;
    } else if (child.children) {
      text += getTextFromNode(child);
    }
  }
  return text;
}

async function processN2LRehypeImageNodes(
  nodes: string | any[],
  libraryID: number,
  dir: string,
  skipSavingImages: boolean = false,
  absolutePath: boolean = false,
  mode: NodeMode = NodeMode.default,
) {
  if (!nodes.length) {
    return;
  }
  for (const node of nodes) {
    const imgKey = node.properties.dataAttachmentKey;
    const attachmentItem = (await Zotero.Items.getByLibraryAndKeyAsync(
      libraryID,
      imgKey,
    )) as Zotero.Item;
    if (!attachmentItem) {
      continue;
    }

    const oldFile = String(await attachmentItem.getFilePathAsync());
    const ext = oldFile.split(".").pop();
    const newAbsPath = formatPath(`${dir}/${imgKey}.${ext}`);
    let newFile = oldFile;
    try {
      // Don't overwrite
      if (skipSavingImages || (await fileExists(newAbsPath))) {
        newFile = newAbsPath;
      } else {
        newFile = (await Zotero.File.copyToUnique(oldFile, newAbsPath)).path;
      }
      newFile = formatPath(
        absolutePath
          ? newFile
          : jointPath(
              getPref("syncAttachmentFolder") as string,
              PathUtils.split(newFile).pop() || "",
            ),
      );
    } catch (e) {
      ztoolkit.log(e);
    }

    let filename = newFile ? newFile : oldFile;
    // If on Windows, convert path to Unix style
    if (Zotero.isWin) {
      filename = Zotero.File.normalizeToUnix(filename);
    }

    const imgStr = `\\begin{figure}[!t]
\\centering
\\includegraphics[width=4.5in]{{./${filename}}}
\\caption{}
\\label{${imgKey}}
\\end{figure}`;
    node.type = "text";
    node.value = imgStr;
  }
}

enum NodeMode {
  default = 0,
  wrap,
  replace,
  direct,
}
