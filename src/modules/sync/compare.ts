/**
 * The decisions behind a sync pass, as pure functions of plain values. No
 * Zotero, file or editor access, so they are unit-tested in Node; `hooks.ts`
 * gathers the inputs and carries out the result.
 */
import { getMetaField } from "../../utils/meta";

export {
  SyncCode,
  compareSides,
  decideAction,
  isFastUpToDate,
  isRecentEdit,
  bodyMatches,
};

enum SyncCode {
  UpToDate = 0,
  NoteAhead,
  MDAhead,
  NeedDiff,
}

type SyncAction = "none" | "defer" | "export" | "import" | "merge";

type Baseline = Pick<SyncStatus, "md5" | "noteMd5" | "lastsync" | "mdModified">;

/**
 * U23: is the .md being edited by something else right now? True when it
 * changed within the last `quietSeconds`. Obsidian autosaves every couple of
 * seconds while you type, and a sync that writes into that window makes it
 * reload the note (cursor to the top) and can misplace keystrokes.
 *
 * Fails open: a missing file, an mtime in the future (clock skew) or a disabled
 * guard all return false, so doubt never silently skips a sync. It also skips
 * the tick right after Zotero's own export, which is harmless.
 */
function isRecentEdit(
  mtime: number | undefined,
  quietSeconds: number,
  now: number,
): boolean {
  if (!(quietSeconds > 0) || !mtime) {
    return false;
  }
  const age = now - mtime;
  return age >= 0 && age < quietSeconds * 1000;
}

/**
 * Conservative fast path: true ONLY when the file's mtime and the note's hash
 * both equal the last sync's. Anything missing or different means "do the full
 * compare", so it can cost time but never miss a change.
 */
function isFastUpToDate(
  mtime: number | undefined,
  noteMd5: () => string,
  baseline: Baseline,
): boolean {
  return (
    !!baseline.mdModified &&
    mtime === baseline.mdModified &&
    noteMd5() === baseline.noteMd5
  );
}

function compareSides(
  baseline: Baseline,
  file: { meta: MDStatus["meta"]; md5: string },
  note: { md5: string; version: number },
): SyncCode {
  if (!file.meta) {
    // No file. lastsync === 0 means this is the first export, so create it;
    // otherwise it existed and was deleted, so do not bring it back.
    return baseline.lastsync === 0 ? SyncCode.NoteAhead : SyncCode.UpToDate;
  }
  // No front matter, or front matter without a version.
  const mdVersion = getMetaField(file.meta, "version");
  if (mdVersion === undefined || Number(mdVersion) < 0) {
    return SyncCode.NeedDiff;
  }
  const mdAhead = file.md5 !== baseline.md5;
  // U23: `version` is only a fallback for records without a note hash. With a
  // baseline the hashes answer precisely, while the file's `version`
  // legitimately trails the note's: the export after an import does not rewrite
  // the file for that one number. Treating that as "note ahead" re-exported the
  // file on every tick, which reloaded the note in Obsidian.
  const noteAhead =
    note.md5 !== baseline.noteMd5 ||
    (!baseline.noteMd5 && Number(mdVersion) !== note.version);
  if (noteAhead && mdAhead) return SyncCode.NeedDiff;
  if (noteAhead) return SyncCode.NoteAhead;
  if (mdAhead) return SyncCode.MDAhead;
  return SyncCode.UpToDate;
}

/**
 * What to do about a compare result. `isProtected` = the note is open, visible
 * and focused in Zotero, where any write to the note reloads the live editor:
 *
 * - Note ahead: your own edits already flow out via the modify notifier.
 * - File ahead (U2b-B): import once you have stopped typing.
 * - Both changed: never merge or open a dialog over the note you are in.
 */
function decideAction(
  code: SyncCode,
  isProtected: boolean,
  isIdle: () => boolean,
): SyncAction {
  switch (code) {
    case SyncCode.NoteAhead:
      return isProtected ? "defer" : "export";
    case SyncCode.MDAhead:
      return isProtected && !isIdle() ? "defer" : "import";
    case SyncCode.NeedDiff:
      return isProtected ? "defer" : "merge";
    default:
      return "none";
  }
}

/**
 * Does the file still hold the body a decision was based on? `undefined`
 * expectation = no decision to protect; `null` = the file did not exist.
 */
function bodyMatches(
  expected: string | null | undefined,
  actual: string | undefined,
): boolean {
  return expected === undefined || (actual ?? null) === expected;
}
