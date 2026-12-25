import { showHint } from "../../utils/hint";
import { getString } from "../../utils/locale";
import { getPref } from "../../utils/prefs";
import { jointPath } from "../../utils/str";
import { isElementVisible } from "../../utils/window";
import { getEditorInstances, getEditorItem } from "../editor/adapter";
import { isEditorIdle } from "../editor/inputActivity";
import {
  SyncCode,
  compareSides,
  decideAction,
  isFastUpToDate,
  isRecentEdit,
} from "./compare";
import { threeWayMerge } from "./merge";
import { createSyncQueue, SyncOptions } from "./queue";

export { setSyncing, unsetSyncing, callSyncing, runSyncExclusive };

const syncQueue = createSyncQueue<Zotero.Item>(runSyncPass);

/** Run `task` while no sync pass is running, and hold off new ones meanwhile. */
const runSyncExclusive = syncQueue.exclusive;

// The recurring auto-sync timer. Kept at module scope so it can be cleared
// IMMEDIATELY on shutdown — a live setInterval holds the plugin's code alive,
// which made Zotero defer plugin removal to a restart (the timer otherwise only
// self-cleared on its NEXT tick, up to syncPeriodSeconds later, so it was still
// running at uninstall time). Clearing it here is part of making the plugin
// removable while enabled (alongside terminating the workers).
let syncTimer: ReturnType<typeof setInterval> | undefined;

function setSyncing() {
  const syncPeriod = getPref("syncPeriodSeconds") as number;
  const enableHint = addon.data.env === "development";
  if (syncPeriod > 0) {
    enableHint && showHint(`${getString("sync-start-hint")} ${syncPeriod} s`);
    unsetSyncing(); // never leave a previous timer running
    syncTimer = ztoolkit.getGlobal("setInterval")(
      () => {
        if (!addon.data.alive) {
          showHint(getString("sync-stop-hint"));
          unsetSyncing();
          return;
        }
        if ((getPref("syncPeriodSeconds") as number) <= 0) {
          return;
        }
        const focused = Zotero.getMainWindow()?.document?.hasFocus() ?? false;
        // Background sync (Zotero unfocused) is what makes Obsidian→Zotero edits
        // propagate live. It's opt-out via `sync.background` (default on); when
        // off, fall back to the old focus-only behavior. Unfocused runs use
        // `background: true` so conflicts are deferred, not popped as a modal.
        const backgroundEnabled = getPref("sync.background") !== false;
        if (!focused && !backgroundEnabled) {
          return;
        }
        // A tick repeats by itself, so it is dropped rather than queued behind
        // a running pass (which may be waiting on an open conflict dialog).
        if (syncQueue.isBusy()) {
          return;
        }
        callSyncing(undefined, {
          quiet: true,
          skipActive: true,
          reason: focused ? "auto" : "auto-background",
          background: !focused,
        });
      },
      Number(syncPeriod) * 1000,
    );
  }
}

/** Stop the auto-sync timer. Safe to call when no timer is running. */
function unsetSyncing() {
  if (syncTimer !== undefined) {
    ztoolkit.getGlobal("clearInterval")(syncTimer);
    syncTimer = undefined;
  }
}

/**
 * Sync `items`, or every synced note when none are given. Resolves once the
 * pass that covers the request has finished.
 */
async function callSyncing(
  items: Zotero.Item[] = [],
  {
    quiet = true,
    skipActive = true,
    reason = "unknown",
    background = false,
  }: {
    quiet?: boolean;
    skipActive?: boolean;
    reason?: string;
    // Background (Zotero unfocused) run: do the full stat-gated compare + diff3
    // auto-merge, but DEFER true conflicts (don't pop the modal diff window,
    // which would steal focus from Obsidian). Deferred conflicts surface on the
    // next focused sync.
    background?: boolean;
  } = {},
) {
  await syncQueue.request(items?.length ? items : undefined, {
    quiet,
    skipActive,
    reason,
    background,
  });
}

async function runSyncPass(
  items: Zotero.Item[] | undefined,
  { quiet, skipActive, reason, background }: SyncOptions,
) {
  // A request can outlive the plugin while it waits its turn.
  if (!addon?.data.alive) {
    return;
  }
  // Started by the user (shortcut, sync manager, note info window). Taken before
  // development mode turns `quiet` off.
  const manual = !quiet && !skipActive && !background;
  // Always log in development mode
  if (addon.data.env === "development") {
    quiet = false;
  }
  let progress;
  try {
    let skippedCount = 0;
    // The part of `skippedCount` that was left alone because the file is fresh.
    let recentCount = 0;
    if (!items) {
      items = Zotero.Items.get(await addon.api.sync.getSyncNoteIds());
    } else {
      items = items.filter((item) => addon.api.sync.isSyncNote(item.id));
    }
    if (items.length === 0) {
      return;
    }
    // The set of notes the user currently has open, visible, AND focused in
    // Zotero — "protected" notes. These are NOT dropped before the compare any
    // more (the old code did, so a focused note never synced at all). Instead
    // they're compared like everything else, then handled specially in the loop
    // below: a one-way external edit (MDAhead) is imported only when the note is
    // idle (U2b-B), and a conflict/auto-merge (NeedDiff) is always deferred —
    // both writes reload the live editor, so neither may touch a note you're
    // typing into.
    //
    // CRUCIAL: gate this on the MAIN WINDOW having OS focus. A note editor
    // iframe's `document.hasFocus()` keeps returning true even while Zotero is
    // in the background (you're typing in Obsidian) — Gecko tracks the iframe's
    // internal focus independently of OS window activation. When Zotero is
    // unfocused you cannot be typing into a Zotero note, so nothing is protected
    // and background runs sync every note.
    let activeNoteIds: number[] = [];
    if (skipActive) {
      const appFocused =
        Zotero.getMainWindow()?.document?.hasFocus?.() ?? false;
      activeNoteIds = !appFocused
        ? []
        : getEditorInstances()
            .filter((editor) => {
              // _popup / _iframeWindow are accessed directly here on purpose:
              // both are guarded (closest()/visibility, and an optional-chained
              // hasFocus in a try/catch) against a dead/partial editor — the
              // adapter accessors don't replicate that, and getEditorPopup adds
              // type friction for no benefit.
              const elem = (editor._popup as XULPopupElement).closest(
                "note-editor",
              );
              if (!elem || !isElementVisible(elem)) {
                return false;
              }
              try {
                return editor._iframeWindow?.document?.hasFocus?.() ?? false;
              } catch (e) {
                return false;
              }
            })
            .map((editor) => getEditorItem(editor).id);
    }
    ztoolkit.log("sync start", reason, items.length, skippedCount);

    if (!quiet) {
      progress = new ztoolkit.ProgressWindow(
        `[${getString("sync-running-hint-title")}] ${
          addon.data.env === "development" ? reason : "enhanced-notes"
        }`,
      )
        .createLine({
          text: `[${getString("sync-running-hint-check")}] 0/${
            items.length
          } ...`,
          type: "default",
          progress: 1,
        })
        .show(-1);
    }
    // Export items of same dir in batch
    const toExport = {} as Record<string, number[]>;
    const toImport: SyncStatus[] = [];
    // Notes in `toImport` whose file must not be written to in this pass.
    const freshImports = new Set<number>();
    const toDiff: SyncStatus[] = [];
    const mdStatusMap = {} as Record<number, MDStatus>;
    let i = 1;
    for (const item of items) {
      const syncStatus = addon.api.sync.getSyncStatus(item.id);
      const filepath = syncStatus.path;

      // Stat-gate: when the MD file is provably unchanged since the last sync
      // AND the note is unchanged, short-circuit to UpToDate and skip the
      // expensive file read+parse+hash. This only ever short-circuits on
      // positive "unchanged" signals; any doubt falls through to the full
      // compare below (which is the pre-U2 behavior), so it can never miss a
      // real change. See brainstorm.md U2.
      let compareResult: SyncCode;
      // U23: if the .md changed on disk moments ago, someone is typing in it
      // right now — leave the note alone this tick, in BOTH directions. An
      // export landing mid-keystroke makes Obsidian reload the open note (the
      // cursor jumps to the top) and its automatic merge can misplace the
      // characters you were typing; an import would read a half-typed line.
      // Treated as UpToDate so the switch below does nothing; the next tick
      // picks it up once the file has been quiet.
      //
      // A manual sync still compares a fresh file, because "bring over what I
      // just wrote" is usually why it was started. It may import, but anything
      // that writes to the file is held back below.
      const mtime = await getFileMtime(syncStatus);
      const quietSeconds = Number(
        getPref("sync.externalEditQuietSeconds") ?? 15,
      );
      const isRecent = isRecentEdit(mtime, quietSeconds, Date.now());
      if (isRecent && !manual) {
        compareResult = SyncCode.UpToDate;
        skippedCount += 1;
        recentCount += 1;
      } else if (isFastUpToDate(mtime, () => getNoteMd5(item), syncStatus)) {
        compareResult = SyncCode.UpToDate;
      } else {
        const mdStatus = await addon.api.sync.getMDStatus(item.id);
        mdStatusMap[item.id] = mdStatus;
        compareResult = compareSides(
          syncStatus,
          {
            meta: mdStatus.meta,
            md5: Zotero.Utilities.Internal.md5(mdStatus.content, false),
          },
          { md5: getNoteMd5(item), version: item.version },
        );
        // Self-populate the file mtime baseline so the next cycle can fast-path
        // while everything stays in sync. Uses the mtime from BEFORE the read: a
        // save landing during it must not be recorded as already compared.
        if (compareResult === SyncCode.UpToDate && mdStatus.meta && mtime) {
          persistMdModified(item.id, syncStatus, mtime);
        }
      }
      const isProtected = activeNoteIds.includes(item.id);
      const action = decideAction(compareResult, isProtected, () =>
        isEditorIdle(item.id),
      );
      const writesFile = action === "export" || action === "merge";
      if (isRecent && writesFile) {
        recentCount += 1;
      }
      switch (isRecent && writesFile ? "defer" : action) {
        case "defer":
          skippedCount += 1;
          break;
        case "export":
          (toExport[filepath] ??= []).push(item.id);
          break;
        case "import":
          toImport.push(syncStatus);
          if (isRecent) {
            freshImports.add(item.id);
          }
          break;
        case "merge":
          // U2b: both sides changed. Try a 3-way auto-merge against the stored
          // baseline; only a real (overlapping) conflict needs the diff dialog.
          if (!(await tryAutoMerge(item, mdStatusMap[item.id], syncStatus))) {
            toDiff.push(syncStatus);
          }
          break;
        default:
          break;
      }
      progress?.changeLine({
        text: `[${getString("sync-running-hint-check")}] ${i}/${
          items.length
        } ...`,
        progress: ((i - 1) / items.length) * 100,
      });
      i += 1;
    }

    let totalCount = Object.keys(toExport).length;
    ztoolkit.log("will be synced:", totalCount, toImport.length, toDiff.length);

    i = 1;
    for (const filepath of Object.keys(toExport)) {
      progress?.changeLine({
        text: `[${getString("sync-running-hint-updateMD")}] ${i}/${
          items.length
        } ...`,
        progress: ((i - 1) / items.length) * 100,
      });
      const itemIDs = toExport[filepath];
      await addon.api.$export.syncMDBatch(
        filepath,
        itemIDs,
        itemIDs.map((id) => mdStatusMap[id].meta!),
        // What each file held when we decided the note was ahead of it.
        Object.fromEntries(
          itemIDs.map((id) => [
            id,
            mdStatusMap[id].meta ? mdStatusMap[id].content : null,
          ]),
        ),
      );
      i += 1;
    }
    i = 1;
    totalCount = toImport.length;
    for (const syncStatus of toImport) {
      progress?.changeLine({
        text: `[${getString(
          "sync-running-hint-updateNote",
        )}] ${i}/${totalCount}, ${toDiff.length} queuing...`,
        progress: ((i - 1) / totalCount) * 100,
      });
      const item = Zotero.Items.get(syncStatus.itemID);
      // Re-read the record and the file rather than trusting the snapshot from
      // the compare: the note may have been unlinked, or its file renamed or
      // deleted, while earlier notes in this pass were being processed.
      if (!item || !addon.api.sync.isSyncNote(item.id)) {
        continue;
      }
      const current = addon.api.sync.getSyncStatus(item.id);
      const { path, filename } = current;
      const filepath = jointPath(path, filename);
      // Before the read, so a save landing during it is still seen as new.
      const importMtime = await getFileMtime(current);
      const mdStatus = await addon.api.sync.getMDStatus(filepath);
      // U23: `ignoreVersion` — `fromMD`'s own "the target note seems to be
      // newer than the file, import anyway?" prompt compares the file's
      // `version` against the note's, and since v1.0.102 the file's `version`
      // legitimately trails the note's (we stopped rewriting the whole file
      // just to update that one number). Getting here already means the
      // compare decided, from the content hashes, that the FILE is ahead and
      // the note is not — so re-deciding it on the very signal that was
      // demoted to a fallback produced a modal on every single auto-sync,
      // including background ones, which stole focus and held the sync lock.
      // Every other caller of `fromMD` already passes this.
      const imported = await addon.api.$import.fromMD(filepath, {
        noteId: item.id,
        ignoreVersion: true,
        automatic: true,
        mdStatus,
      });
      // Only refresh the file's metadata if the import actually happened. A
      // bailed-out import (cancelled prompt, unreadable file) used to fall
      // straight through to this export, which would then write the UNCHANGED
      // note back over the file — silently destroying the external edit that
      // triggered the import in the first place.
      if (imported && freshImports.has(item.id)) {
        // Someone may still be typing in the file, so only record that both
        // sides now agree on the body that was imported. A save made since then
        // shows up as a plain file change in the next pass.
        addon.api.sync.updateSyncStatus(item.id, {
          ...current,
          md5: Zotero.Utilities.Internal.md5(mdStatus.content, false),
          noteMd5: getNoteMd5(item),
          lastsync: new Date().getTime(),
          mdModified: importMtime,
          baseMd: mdStatus.content,
        });
      } else if (imported) {
        await addon.api.$export.syncMDBatch(path, [item.id], [mdStatus.meta!], {
          [item.id]: mdStatus.content,
        });
      }
      i += 1;
    }
    i = 1;
    totalCount = toDiff.length;
    // In a background run, never open the modal diff window — it would yank
    // focus away from Obsidian. Leave the conflict unresolved (its sync status
    // isn't advanced), so the next FOCUSED sync re-detects and resolves it; just
    // surface a non-blocking hint.
    if (background) {
      if (toDiff.length > 0) {
        showHint(
          `${toDiff.length} note conflict(s) need review — focus Zotero to resolve.`,
        );
      }
    } else {
      for (const syncStatus of toDiff) {
        progress?.changeLine({
          text: `[${getString("sync-running-hint-diff")}] ${i}/${totalCount}...`,
          progress: ((i - 1) / totalCount) * 100,
        });

        await addon.hooks.onShowSyncDiff(
          syncStatus.itemID,
          jointPath(syncStatus.path, syncStatus.filename),
        );
        i += 1;
      }
    }
    const syncCount =
      Object.keys(toExport).length + toImport.length + toDiff.length;
    // "Up To Date" would be wrong next to a skipped note: it may well not be.
    const results: string[] = [];
    if (syncCount) {
      results.push(`${syncCount} ${getString("sync-running-hint-synced")}`);
    } else if (!skippedCount) {
      results.push(getString("sync-running-hint-upToDate"));
    }
    if (skippedCount) {
      results.push(
        `${skippedCount} skipped` +
          (recentCount ? " (file changed seconds ago)" : ""),
      );
    }
    progress?.changeLine({
      text: `[${getString("sync-running-hint-finish")}] ${results.join(", ")}`,
      progress: 100,
    });
  } catch (e) {
    ztoolkit.log("[EnhancedNotes Syncing Error]", e);
    showHint(`Sync Error: ${String(e)}`);
  } finally {
    progress?.startCloseTimer(5000);
  }
}

/** The .md file's mtime, or undefined when it is missing or unreadable. */
async function getFileMtime(
  syncStatus: SyncStatus,
): Promise<number | undefined> {
  try {
    return (
      (await IOUtils.stat(jointPath(syncStatus.path, syncStatus.filename)))
        .lastModified || undefined
    );
  } catch (e) {
    return undefined;
  }
}

/**
 * MD5 of a note's HTML, recomputed only when the HTML changed. Keyed on the
 * text itself rather than `version`/`dateModified`: a local edit does not bump
 * `version`, and `dateModified` has one-second resolution, so either could
 * report a changed note as unchanged.
 */
const noteMd5Cache = new Map<number, { html: string; md5: string }>();
function getNoteMd5(noteItem: Zotero.Item): string {
  const html = noteItem.getNote();
  const cached = noteMd5Cache.get(noteItem.id);
  if (cached?.html === html) {
    return cached.md5;
  }
  const md5 = Zotero.Utilities.Internal.md5(html, false);
  noteMd5Cache.set(noteItem.id, { html, md5 });
  return md5;
}

/** Persist the MD file mtime baseline used by {@link isFastUpToDate}. */
function persistMdModified(
  noteId: number,
  syncStatus: SyncStatus,
  mtime: number,
) {
  if (syncStatus.mdModified === mtime) {
    return;
  }
  addon.api.sync.updateSyncStatus(noteId, { ...syncStatus, mdModified: mtime });
}

/**
 * U2b 3-way auto-merge for a both-sides-changed note. Compares in MD-body space:
 * `base` = the stored baseline (`SyncStatus.baseMd`), `mine` = the note rendered
 * to MD, `theirs` = the current MD file body. On a clean (non-overlapping) merge
 * it applies the result to the note AND re-exports to the file, returning true so
 * the caller skips the diff dialog. Any baseline gap, render failure, or real
 * conflict → returns false (fall back to manual resolution). Never throws.
 */
async function tryAutoMerge(
  noteItem: Zotero.Item,
  mdStatus: MDStatus,
  syncStatus: SyncStatus,
): Promise<boolean> {
  const base = syncStatus.baseMd;
  if (base === undefined || !mdStatus) {
    return false; // no common ancestor → cannot 3-way merge
  }
  const noteHTML = noteItem.getNote();
  try {
    // mine: the note as an MD body, in the same representation as baseMd.
    const mineFull = await addon.api.convert.note2md(
      noteItem,
      syncStatus.path,
      {
        withYAMLHeader: true,
        keepNoteLink: false,
      },
    );
    const mine = addon.api.sync.getMDStatusFromContent(mineFull).content;
    const theirs = mdStatus.content;

    const merged = threeWayMerge(base, mine, theirs);
    if (!merged.clean) {
      return false;
    }

    // Apply merged MD → note, then re-export note → file (updates baseMd, md5s).
    const noteStatus = addon.api.sync.getNoteStatus(noteItem.id);
    if (!noteStatus) {
      return false;
    }
    const parsed = await addon.api.convert.md2note(
      { ...mdStatus, content: merged.text },
      noteItem,
      { isImport: true, automatic: true },
    );
    if (noteItem.getNote() !== noteHTML) {
      // Edited while we were merging. Leave both sides for the next pass
      // instead of overwriting the edit or raising a dialog about it.
      return true;
    }
    noteItem.setNote(noteStatus.meta + parsed + noteStatus.tail);
    // skipBN so this write doesn't re-trigger onSyncing via the modify notifier.
    await noteItem.saveTx({ notifierData: { skipBN: true } });
    await addon.api.$export.syncMDBatch(
      syncStatus.path,
      [noteItem.id],
      undefined,
      { [noteItem.id]: theirs },
    );
    return true;
  } catch (e) {
    ztoolkit.log("tryAutoMerge failed; falling back to diff", e);
    return false;
  }
}
