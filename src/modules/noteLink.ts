import { getNoteLinkParams } from "../utils/link";

const EXTENSION_KEY = "zotero://note";

let restore: (() => void) | undefined;

function getExtensions(): Record<string, unknown> {
  return (Services.io.getProtocolHandler("zotero") as any).wrappedJSObject
    ._extensions;
}

/** Put back whatever handled `zotero://note` links before this plugin did. */
export function unregisterNoteLinkProxyHandler() {
  restore?.();
  restore = undefined;
}

export function registerNoteLinkProxyHandler() {
  const openNoteExtension = {
    noContent: true,
    doAction: async (uri: any) => {
      const linkParams = getNoteLinkParams(uri.spec);
      if (linkParams.noteItem) {
        addon.hooks.onOpenNote(linkParams.noteItem.id, "auto", {
          lineIndex: linkParams.lineIndex,
          sectionName: linkParams.sectionName,
        });
      }
    },
    newChannel: function (uri: any) {
      this.doAction(uri);
    },
  };
  unregisterNoteLinkProxyHandler();
  const extensions = getExtensions();
  const hadPrevious = EXTENSION_KEY in extensions;
  const previous = extensions[EXTENSION_KEY];
  extensions[EXTENSION_KEY] = openNoteExtension;
  restore = () => {
    // Leave it alone if something else has replaced our handler since.
    if (extensions[EXTENSION_KEY] !== openNoteExtension) return;
    if (hadPrevious) {
      extensions[EXTENSION_KEY] = previous;
    } else {
      delete extensions[EXTENSION_KEY];
    }
  };
}
