import { createEndpoint, HTTPError, parseJSONBody } from "../utils/endpoint";
import { isInsideAny, parseFolderList } from "../utils/paths";
import { getPref } from "../utils/prefs";
import { formatPath, jointPath } from "../utils/str";
import { getCiteKey } from "./template/model";

export { registerLinkEndpoint, unregisterLinkEndpoint };

const ENDPOINT_PATH = "/enhanced-notes/link";

interface LinkResult {
  noteKey: string;
  noteID: number;
  itemKey: string;
  created: boolean;
  path: string;
  filename: string;
}

/**
 * Adopt an existing Markdown file as a synced Zotero note, over the local HTTP
 * server — the "start syncing from Obsidian" direction.
 *
 * Zotero can already adopt a file from its own side (Add Note → Import from
 * Markdown File, and Sync Manager → Link…), but both need a human driving the
 * Zotero UI. This lets the vault initiate: an Obsidian Templater script that
 * already knows the cite key can hand the file to Zotero and get back the note
 * key to write into its front matter.
 *
 * POST application/json:
 *   { "citekey": "pindyck-Microeconomics-2018",
 *     "path": "/Users/josh/Vault/Sources/ch3-a.md" }
 *
 * Responds `{ noteKey, noteID, itemKey, created, path, filename }`.
 *
 * Semantics, per the U23 design discussion:
 * - **The file wins.** The note is created from the file's content, then the
 *   file is re-exported so it gains the front matter sync needs.
 * - **Keyed on the file, not the item.** One item may own many notes (a note
 *   per chapter is the motivating case), so an item that already has notes is
 *   never a reason to refuse. But a *file* that is already linked returns its
 *   existing note with `created: false`, so a Templater script can run on every
 *   save without spawning duplicates.
 * - **An unresolved cite key is an error, never a guess.** Zero or multiple
 *   matches both fail: silently attaching a chapter note to the wrong book is
 *   worse than making the caller fix the key.
 * - **Only Markdown files in known folders.** Adopting a file reads it into the
 *   library and rewrites it, so the path must be a `.md` inside a folder that
 *   already holds a synced note, or one listed in the `server.linkFolders` pref.
 */
const LinkEndpoint = createEndpoint({
  method: "POST",
  getToken: () => String(getPref("server.token") ?? ""),
  handle: async (raw) => {
    const request = parseJSONBody(raw);
    const citekey = String(request.citekey ?? "").trim();
    if (!citekey) throw new HTTPError(400, "Missing citekey");
    const rawPath = String(request.path ?? "").trim();
    if (!rawPath) throw new HTTPError(400, "Missing path");
    const filepath = await checkLinkPath(rawPath);

    const libraryID =
      typeof request.libraryID === "number" && request.libraryID > 0
        ? request.libraryID
        : Zotero.Libraries.userLibraryID;
    return await linkFileToItem(libraryID, citekey, filepath);
  },
});

/** Validate before touching the disk, so a refusal says nothing about it. */
async function checkLinkPath(rawPath: string): Promise<string> {
  const filepath = formatPath(rawPath);
  if (!/\.md$/i.test(filepath)) {
    throw new HTTPError(400, "Only .md files can be linked");
  }
  const folders = parseFolderList(getPref("server.linkFolders"));
  for (const id of await addon.api.sync.getSyncNoteIds()) {
    const dir = addon.api.sync.getSyncStatus(id).path;
    if (dir) folders.push(dir);
  }
  if (!isInsideAny(filepath, folders)) {
    throw new HTTPError(
      403,
      "That path is outside the synced folders. Add its folder under Settings → Enhanced Notes → Sync → Folders Obsidian may link from.",
    );
  }
  return filepath;
}

/**
 * Resolve a cite key to exactly one regular item.
 *
 * Deliberately uses the same `getCiteKey` the rest of the plugin uses for the
 * forward direction (Better BibTeX → `extra` "Citation Key:" → the native
 * `citationKey` field), so a key that produces a given filename resolves back
 * to the item that produced it. A reimplementation here could disagree with
 * the exporter and match a different item.
 */
async function findItemByCiteKey(
  libraryID: number,
  citekey: string,
): Promise<Zotero.Item> {
  const candidates =
    (await findCandidates(libraryID, citekey)) ??
    // getAll(libraryID, onlyTopLevel): regular items are top level.
    ((await Zotero.Items.getAll(libraryID, true)) as Zotero.Item[]);
  const matches = candidates.filter(
    (item) =>
      item.libraryID === libraryID &&
      item.isRegularItem() &&
      !item.deleted &&
      getCiteKey(item) === citekey,
  );
  if (matches.length === 0) {
    throw new HTTPError(
      404,
      `No item with citekey "${citekey}" in library ${libraryID}`,
    );
  }
  if (matches.length > 1) {
    throw new HTTPError(
      409,
      `Citekey "${citekey}" matches ${matches.length} items (${matches
        .map((i) => i.key)
        .join(", ")}); cannot choose one.`,
    );
  }
  return matches[0];
}

/**
 * Items that could carry `citekey`, without loading the whole library: those
 * Better BibTeX has indexed under it, plus those whose native field or `extra`
 * mentions it. A superset that the caller verifies. Returns undefined when it
 * cannot be complete, so the caller falls back to a full scan.
 */
async function findCandidates(
  libraryID: number,
  citekey: string,
): Promise<Zotero.Item[] | undefined> {
  try {
    const ids = new Set<number>();
    // BBT is an optional plugin; type it loosely.
    const bbt = (Zotero as any).BetterBibTeX;
    if (bbt) {
      const keys = bbt.KeyManager?.all?.();
      if (!Array.isArray(keys) || !keys.length) return undefined;
      for (const key of keys) {
        if (key.citationKey === citekey) ids.add(key.itemID);
      }
    }
    const search = new Zotero.Search();
    (search as any).libraryID = libraryID;
    search.addCondition("joinMode", "any");
    search.addCondition("citationKey" as any, "is", citekey);
    search.addCondition("extra" as any, "contains", citekey);
    for (const id of await search.search()) ids.add(id);
    return (await Zotero.Items.getAsync(Array.from(ids))) as Zotero.Item[];
  } catch (e) {
    ztoolkit.log("cite key lookup failed; scanning the library", e);
    return undefined;
  }
}

/** The note already syncing to `filepath`, if there is one. */
async function findNoteSyncedTo(dir: string, filename: string) {
  for (const id of await addon.api.sync.getSyncNoteIds()) {
    const status = addon.api.sync.getSyncStatus(id);
    if (status?.path === dir && status?.filename === filename) {
      const note = Zotero.Items.get(id);
      // A stale record whose note was deleted must not block a re-link.
      if (note?.isNote() && !note.deleted) {
        return note;
      }
    }
  }
  return undefined;
}

async function linkFileToItem(
  libraryID: number,
  citekey: string,
  filepath: string,
): Promise<LinkResult> {
  if (!(await IOUtils.exists(filepath))) {
    throw new HTTPError(404, `No file at ${filepath}`);
  }
  const split = PathUtils.split(filepath);
  const filename = split.pop();
  if (!filename) {
    throw new HTTPError(400, `Not a file path: ${filepath}`);
  }
  const dir = formatPath(split.join("/"));

  // Already adopted → hand back the same note rather than making a second one.
  const existing = await findNoteSyncedTo(dir, filename);
  if (existing) {
    return {
      noteKey: existing.key,
      noteID: existing.id,
      itemKey: existing.parentItem?.key ?? "",
      created: false,
      path: dir,
      filename,
    };
  }

  const item = await findItemByCiteKey(libraryID, citekey);

  const note = new Zotero.Item("note");
  note.libraryID = item.libraryID;
  note.parentItemID = item.id;
  await note.saveTx();

  try {
    // Register the pairing before importing so the export step below reuses
    // this exact filename instead of deriving a fresh (cite-key based) one.
    addon.api.sync.updateSyncStatus(note.id, {
      path: dir,
      filename,
      md5: "",
      noteMd5: "",
      lastsync: 0,
      itemID: note.id,
    });
    // File wins: pull its content in, then re-export so the file gains the
    // front matter sync depends on. Mirrors Sync Manager's "File wins" branch.
    const imported = await addon.api.$import.fromMD(jointPath(dir, filename), {
      noteId: note.id,
      ignoreVersion: true,
      automatic: true,
    });
    if (!imported) {
      throw new Error("the file could not be read");
    }
    await addon.api.$export.syncMDBatch(dir, [note.id]);
  } catch (e) {
    // Leave nothing half-linked: drop the record and the empty note we made.
    addon.api.sync.removeSyncNote(note.id);
    try {
      await note.eraseTx();
    } catch (eraseError) {
      ztoolkit.log("linkFileToItem cleanup failed", eraseError);
    }
    throw new HTTPError(500, `Could not link ${filename}: ${String(e)}`);
  }

  return {
    noteKey: note.key,
    noteID: note.id,
    itemKey: item.key,
    created: true,
    path: dir,
    filename,
  };
}

function registerLinkEndpoint(): void {
  Zotero.Server.Endpoints[ENDPOINT_PATH] = LinkEndpoint;
}

function unregisterLinkEndpoint(): void {
  delete Zotero.Server.Endpoints[ENDPOINT_PATH];
}
