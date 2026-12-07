import { config } from "../../package.json";
import { showHint } from "./hint";
import { getString } from "./locale";
import { addLineToNote } from "./note";
import { getEditorInstances, getEditorItem } from "../modules/editor/adapter";

export { openLinkCreator };

async function openLinkCreator(
  currentNote: Zotero.Item,
  options?: {
    mode?: "inbound" | "outbound";
    lineIndex?: number;
  },
) {
  if (!currentNote.id) {
    showHint(getString("alert-linkCreator-emptyNote"));
    return;
  }
  const io = {
    openedNoteIDs: Array.from(
      new Set(
        getEditorInstances()
          .map((editor) => getEditorItem(editor)?.id)
          .filter((id) => id),
      ),
    ),
    currentNoteID: currentNote.id,
    currentLineIndex: options?.lineIndex,
    mode: options?.mode,
    deferred: Zotero.Promise.defer(),
  } as any;

  Services.ww.openWindow(
    // @ts-ignore openWindow/confirmEx accept a null parent; the types do not
    null,
    `chrome://${config.addonRef}/content/linkCreator.xhtml`,
    `${config.addonRef}-linkCreator`,
    "chrome,modal,centerscreen,resizable=yes",
    io,
  );
  await io.deferred.promise;

  const targetNote = Zotero.Items.get(io.targetNoteID);

  if (!targetNote) return;

  const sourceNotes = Zotero.Items.get(io.sourceNoteIDs as number[]);
  let content = "";
  for (const note of sourceNotes) {
    content += await addon.api.template.runQuickInsertTemplate(
      note,
      targetNote,
      { dryRun: false },
    );
    content += "\n";
  }
  const lineIndex = io.lineIndex;

  await addLineToNote(targetNote, content, lineIndex);
}
