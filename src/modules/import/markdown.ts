import { addLineToNote } from "../../utils/note";
import { config } from "../../../package.json";
import { getMetaField } from "../../utils/meta";

export async function fromMD(
  filepath: string,
  options: {
    noteId?: number;
    ignoreVersion?: boolean;
    append?: boolean;
    appendLineIndex?: number;
    /** Not started by the user: external images follow the sync preference. */
    automatic?: boolean;
    /** The file, if the caller has just read it. */
    mdStatus?: MDStatus;
  } = {},
) {
  const mdStatus =
    options.mdStatus ?? (await addon.api.sync.getMDStatus(filepath));
  if (!mdStatus.meta) {
    // Missing or unreadable. Going on would replace the note with nothing.
    ztoolkit.log(`Import Error: cannot read ${filepath}`);
    return;
  }
  let noteItem = options.noteId ? Zotero.Items.get(options.noteId) : undefined;
  const mdVersion = getMetaField(mdStatus.meta, "version");
  if (
    !options.ignoreVersion &&
    typeof mdVersion === "number" &&
    typeof noteItem?.version === "number" &&
    mdVersion < noteItem?.version
  ) {
    if (
      !Zotero.getMainWindow().confirm(
        `The target note seems to be newer than the file ${filepath}. Are you sure you want to import it anyway?`,
      )
    ) {
      return;
    }
  }
  const noteStatus = noteItem
    ? addon.api.sync.getNoteStatus(noteItem.id)
    : {
        meta: `<div data-schema-version="${config.dataSchemaVersion}">`,
        content: "",
        tail: "</div>",
      };

  if (!noteItem) {
    const _noteItem = await addon.hooks.onCreateNote({
      noSave: true,
    });
    if (!_noteItem) {
      return;
    }
    noteItem = _noteItem;
    await noteItem.saveTx({
      notifierData: {
        autoSyncDelay: Zotero.Notes.AUTO_SYNC_DELAY,
      },
    });
  }
  const parsedContent = await addon.api.convert.md2note(mdStatus, noteItem, {
    isImport: true,
    automatic: options.automatic,
  });
  ztoolkit.log("import", noteStatus);

  if (options.append) {
    await addLineToNote(noteItem, parsedContent, options.appendLineIndex || -1);
  } else {
    noteItem.setNote(noteStatus!.meta + parsedContent + noteStatus!.tail);
    await noteItem.saveTx({
      notifierData: {
        autoSyncDelay: Zotero.Notes.AUTO_SYNC_DELAY,
      },
    });
  }
  return noteItem;
}
