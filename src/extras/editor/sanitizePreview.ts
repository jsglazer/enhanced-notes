/**
 * Allow-list sanitizer for the note-link hover preview.
 *
 * The preview shows another note's stored HTML inside the live note-editor
 * document. That HTML never passed through the editor's schema, and it can come
 * from a shared group library or a synced Markdown file, so it is untrusted:
 * inserted as-is, an `<img onerror>` in it would run with access to the editor.
 *
 * The HTML is parsed into an inert document (nothing loads or runs there),
 * stripped down to known-good elements and attributes, and handed back as
 * NODES. It is deliberately never re-serialized to a string, since re-parsing
 * sanitized markup is what makes mutation-XSS possible.
 */

import { isSafeLinkURL } from "../../utils/safeURL";

export { sanitizePreviewHTML, sanitizeStyle };

const words = (s: string) => new Set(s.trim().split(/\s+/));

const ALLOWED_TAGS = words(`
  a abbr b blockquote br code col colgroup dd del div dl dt em figcaption figure
  h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span strike
  strong sub sup table tbody td tfoot th thead tr u ul var
  math semantics annotation mrow mi mn mo ms mtext mspace msup msub msubsup
  mfrac msqrt mroot mstyle merror mpadded mphantom menclose mover munder
  munderover mtable mtr mtd mlabeledtr mmultiscripts mprescripts none
  svg g path line
`);

/** Removed together with their content; any other unknown tag is unwrapped. */
const DROPPED_TAGS = words(`
  script style iframe frame frameset object embed applet template noscript
  link meta base title head form input button select option textarea audio
  video source track canvas portal slot foreignobject use image animate
  animatemotion animatetransform set annotation-xml
`);

const ALLOWED_ATTRIBUTES = words(`
  class title alt width height colspan rowspan start reversed dir lang
  aria-hidden aria-label role
  viewbox preserveaspectratio d x1 x2 y1 y2 stroke-width
  display mathvariant mathcolor mathbackground mathsize encoding accent
  accentunder stretchy fence separator lspace rspace minsize maxsize
  displaystyle scriptlevel linethickness columnalign columnspacing columnlines
  rowspacing rowlines rowalign notation depth voffset
`);

/** Drop declarations that could load a resource or escape the popup. */
function sanitizeStyle(style: string): string {
  return style
    .split(";")
    .map((declaration) => declaration.trim())
    .filter(
      (declaration) =>
        /^[a-z-]+\s*:/i.test(declaration) &&
        !/url|image|expression|binding|behavior|fixed|sticky|[\\@]|\/\*/i.test(
          declaration,
        ),
    )
    .join("; ");
}

function scrubAttributes(element: Element) {
  const tag = element.localName.toLowerCase();
  for (const { name, value } of Array.from(element.attributes)) {
    const attribute = name.toLowerCase();
    if (attribute === "style") {
      const style = sanitizeStyle(value);
      if (style) {
        element.setAttribute(name, style);
        continue;
      }
    } else if (attribute === "href") {
      if (tag === "a" && isSafeLinkURL(value)) continue;
    } else if (attribute === "src") {
      // Embedded images are inlined as data URLs before they get here. A remote
      // image would let a shared note see when it is being previewed.
      if (tag === "img" && /^data:image\//i.test(value)) continue;
    } else if (
      ALLOWED_ATTRIBUTES.has(attribute) ||
      /^data-[a-z-]+$/.test(attribute)
    ) {
      continue;
    }
    element.removeAttribute(name);
  }
}

/** A snapshot, so the tree can be changed while walking it. */
function childrenOf(parent: Element) {
  return Array.from(parent.childNodes) as ChildNode[];
}

function scrubChildren(parent: Element) {
  for (const child of childrenOf(parent)) {
    if (child.nodeType === 3) {
      continue;
    }
    if (child.nodeType !== 1) {
      child.remove();
      continue;
    }
    const element = child as Element;
    const tag = element.localName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) {
      element.remove();
      continue;
    }
    scrubChildren(element);
    if (ALLOWED_TAGS.has(tag)) {
      scrubAttributes(element);
    } else {
      element.replaceWith(...childrenOf(element));
    }
  }
}

function sanitizePreviewHTML(html: string, target: Document): DocumentFragment {
  const inert = new DOMParser().parseFromString(
    `<!DOCTYPE html><html><body>${html}</body></html>`,
    "text/html",
  );
  scrubChildren(inert.body);
  const fragment = target.createDocumentFragment();
  for (const node of childrenOf(inert.body)) {
    fragment.appendChild(target.importNode(node, true));
  }
  return fragment;
}
