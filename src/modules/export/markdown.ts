import { showHintWithLink } from "../../utils/hint";
import { getPref } from "../../utils/prefs";
import { bodyMatches } from "../sync/compare";
import {
  fileExists,
  formatPath,
  jointPath,
  writeNoteFile,
} from "../../utils/str";

export async function saveMD(
  filename: string,
  noteId: number,
  options: {
    keepNoteLink?: boolean;
    withYAMLHeader?: boolean;
  } = {},
) {
  const noteItem = Zotero.Items.get(noteId);
  const dir = jointPath(...PathUtils.split(formatPath(filename)).slice(0, -1));
  await IOUtils.makeDirectory(dir);
  const hasImage = noteItem.getNote().includes("<img");
  if (hasImage) {
    const attachmentsDir = jointPath(
      dir,
      getPref("syncAttachmentFolder") as string,
    );
    await IOUtils.makeDirectory(attachmentsDir);
  }
  await writeNoteFile(
    filename,
    await addon.api.convert.note2md(noteItem, dir, options),
  );

  showHintWithLink(`Note Saved to ${filename}`, "Show in Folder", (ev) => {
    Zotero.File.reveal(filename);
  });
}

/**
 * Reduce a file's text to the parts a rewrite would be justified by: the body,
 * and every front-matter field except the generated `version`. Trailing
 * whitespace is dropped for the same reason. Used only to decide whether to
 * touch the file — never to decide what to write.
 */
function normalizeForCompare(text: string) {
  const frontMatter = text.match(/^---\n[\s\S]*?\n---(?=\n|$)/);
  if (!frontMatter) {
    return text.trimEnd();
  }
  const masked = frontMatter[0].replace(/\nversion:[^\n]*/, "\nversion:*");
  return (masked + text.slice(frontMatter[0].length)).trimEnd();
}

/** mtime for the sync stat-gate; 0 (= always do a full compare) if unknown. */
async function getMtime(filePath: string): Promise<number> {
  try {
    return (await IOUtils.stat(filePath)).lastModified || 0;
  } catch (e) {
    return 0;
  }
}

/** The file's current text, or undefined when it is missing or unreadable. */
async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    if (await fileExists(filePath)) {
      return (await Zotero.File.getContentsAsync(filePath, "utf-8")) as string;
    }
  } catch (e) {
    ztoolkit.log("syncMDBatch could not read existing file", filePath, e);
  }
  return undefined;
}

/**
 * Export notes to their synced files and record the new sync baseline.
 *
 * A file that changes while its note is being converted is left untouched and
 * its baseline is not advanced, so the next pass sees both sides as changed and
 * merges them. `expectedBodies` extends that protection back to when the caller
 * decided to export: the front-matter-stripped body each file held then, or
 * null if there was no file.
 */
export async function syncMDBatch(
  saveDir: string,
  noteIds: number[],
  metaList?: Record<string, any>[],
  expectedBodies: Record<number, string | null> = {},
) {
  const noteItems = Zotero.Items.get(noteIds);
  await IOUtils.makeDirectory(saveDir);
  const attachmentsDir = jointPath(
    saveDir,
    getPref("syncAttachmentFolder") as string,
  );
  const hasImage = noteItems.some((noteItem) =>
    noteItem.getNote().includes("<img"),
  );
  if (hasImage) {
    await IOUtils.makeDirectory(attachmentsDir);
  }
  for (const [i, noteItem] of noteItems.entries()) {
    // Reuse the note's already-assigned filename so a re-sync never renames or
    // re-collides the file. Only derive a name for a note that isn't linked yet
    // — and make it unique within saveDir so multiple notes on one item don't
    // all land on a single <citekey>.md (prompts for a short ID on a clash).
    const filename = addon.api.sync.isSyncNote(noteItem.id)
      ? addon.api.sync.getSyncStatus(noteItem.id).filename ||
        (await addon.api.sync.getUniqueMDFileName(noteItem.id, saveDir))
      : await addon.api.sync.getUniqueMDFileName(noteItem.id, saveDir);
    const filePath = jointPath(saveDir, filename);

    // U23: read what's on disk once — it serves two purposes below.
    const existingContent = await readIfExists(filePath);
    const existingBody =
      existingContent === undefined
        ? undefined
        : addon.api.sync.getMDStatusFromContent(existingContent).content;
    if (!bodyMatches(expectedBodies[noteItem.id], existingBody)) {
      ztoolkit.log("syncMDBatch: file changed since the compare", filePath);
      continue;
    }

    // U23: never drop front matter the user wrote. `note2md` merges any
    // user-owned keys from `cachedYAMLHeader` back into the header it builds,
    // but several callers (the "Import from Markdown file" command, the link
    // dialog, the auto-merge) pass no meta at all — so the first export after
    // linking an existing Obsidian note rewrote the file with ONLY the
    // generated fields, wiping hand-written front matter. When the caller has
    // no cached header, recover it straight from the file we're about to
    // overwrite.
    let cachedYAMLHeader = metaList?.[i];
    if (!cachedYAMLHeader && existingContent !== undefined) {
      cachedYAMLHeader =
        addon.api.sync.getMDStatusFromContent(existingContent).meta ??
        undefined;
    }

    // Hash the exact HTML being converted. An edit made during the conversion
    // must still count as unsynced afterwards. (`note2md` reads the note before
    // its first await, so both see the same text.)
    const noteHTML = noteItem.getNote();
    const content = await addon.api.convert.note2md(noteItem, saveDir, {
      keepNoteLink: false,
      withYAMLHeader: true,
      cachedYAMLHeader,
    });
    // U23: an identical rewrite still bumps the file's mtime, and Obsidian
    // reloads the open note on that alone — throwing the cursor back to the top
    // of the document mid-sentence. Only touch the file when it actually
    // changes; the sync status below is refreshed either way.
    //
    // Two kinds of difference do NOT count as a change:
    //
    // - Trailing blank lines. A note carries no trailing empty paragraphs, so
    //   every export ends at exactly one newline — while a blank line left at
    //   the end of the file in Obsidian (very common: it's where the cursor
    //   sits as you write) is real. Zotero stripped it, the user typed it back,
    //   and the two never settled.
    // - The generated `version` field alone. The sync loop exports immediately
    //   after importing an external edit, "to keep the metadata synced" — but
    //   the body it writes came from that very file, so the ONLY difference is
    //   the `version` the import just bumped. That made every Obsidian edit
    //   cost a full-file rewrite for one changed number, which is what reloaded
    //   the note and moved the cursor. `doCompare` no longer treats a stale
    //   `version` as a reason to re-export, so leaving it behind is safe.
    const unchanged =
      existingContent !== undefined &&
      normalizeForCompare(existingContent) === normalizeForCompare(content);
    // Taken before the re-read: if the file changes after it, the recorded
    // mtime won't match and the next pass does a full compare.
    let mdModified = await getMtime(filePath);
    if (
      (await readIfExists(filePath)) !== existingContent ||
      (existingContent === undefined && (await fileExists(filePath)))
    ) {
      ztoolkit.log("syncMDBatch: file changed during export", filePath);
      continue;
    }
    if (!unchanged) {
      await writeNoteFile(filePath, content);
      mdModified = await getMtime(filePath);
    }
    // Baseline the compare against what is actually ON DISK, so a skipped write
    // doesn't leave the next tick reporting a difference forever.
    const onDisk = unchanged ? (existingContent as string) : content;
    // Front-matter-stripped body = the agreed state at this sync. Stored as the
    // diff3 common ancestor (U2b) and hashed for the stat-gate.
    const baseMd = addon.api.sync.getMDStatusFromContent(onDisk).content;
    addon.api.sync.updateSyncStatus(noteItem.id, {
      path: saveDir,
      filename,
      itemID: noteItem.id,
      md5: Zotero.Utilities.Internal.md5(baseMd, false),
      noteMd5: Zotero.Utilities.Internal.md5(noteHTML, false),
      lastsync: new Date().getTime(),
      mdModified,
      baseMd,
    });
  }
}
