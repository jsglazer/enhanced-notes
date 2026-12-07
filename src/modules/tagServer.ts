import { createEndpoint, HTTPError, parseJSONBody } from "../utils/endpoint";
import { getPref } from "../utils/prefs";

export { registerTagEndpoint, unregisterTagEndpoint };

const ENDPOINT_PATH = "/enhanced-notes/tag";

// Zotero tag types: 0 = manual (the blue tags a user typed), 1 = automatic
// (the orange ones an importer/translator added, which Zotero will happily
// wipe on a re-import). These are user-meaningful class/term tags, so they
// go in as manual.
const TAG_TYPE_MANUAL = 0;

interface TagResult {
  itemKey: string;
  added: string[];
  existing: string[];
}

/**
 * Adds tags to a Zotero item over the local HTTP server (default port 23119) —
 * the write counterpart to `colorLabelsServer`'s read endpoint.
 *
 * This exists because Zotero's own local API (`server_localAPI.js`) is
 * GET-only by construction — all 21 of its endpoints declare
 * `supportedMethods = ["GET"]` — and Better BibTeX's JSON-RPC is likewise
 * read/export only. There is no stock write verb to call, so a consumer that
 * wants to tag an item (Obsidian's "New Source" template, tagging the parent
 * item it just cited) needs a plugin to provide one.
 *
 * POST application/json:
 *   { "itemKey": "ABCD2345", "libraryID": 1, "tags": ["2026-B", "POGO801"] }
 * `libraryID` is optional and defaults to the user library. If `itemKey`
 * resolves to a child item (attachment or note), the tags land on its parent —
 * tagging the source, never the PDF hanging off it.
 *
 * Responds `{ itemKey, added: [...], existing: [...] }`. Tags already on the
 * item are reported under `existing` and not re-added, so a caller may POST
 * the same tags repeatedly (the same source picked for several sessions)
 * without duplicating anything or bumping the item's version.
 */
const TagEndpoint = createEndpoint({
  method: "POST",
  getToken: () => String(getPref("server.token") ?? ""),
  handle: async (raw) => {
    const request = parseJSONBody(raw);
    const itemKey = String(request.itemKey ?? "").trim();
    if (!itemKey) throw new HTTPError(400, "Missing itemKey");

    const tags = (Array.isArray(request.tags) ? request.tags : [])
      .map((t) => String(t ?? "").trim())
      .filter((t) => t.length > 0);
    if (tags.length === 0) throw new HTTPError(400, "Missing tags");

    const libraryID =
      typeof request.libraryID === "number" && request.libraryID > 0
        ? request.libraryID
        : Zotero.Libraries.userLibraryID;
    return await addTags(libraryID, itemKey, tags);
  },
});

async function addTags(
  libraryID: number,
  itemKey: string,
  tags: string[],
): Promise<TagResult> {
  let item = (await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    itemKey,
  )) as Zotero.Item | false;
  if (!item) {
    throw new HTTPError(404, `No item ${itemKey} in library ${libraryID}`);
  }

  // Tag the source, not an attachment or note hanging off it.
  if (item.parentItemID) {
    const parent = await Zotero.Items.getAsync(item.parentItemID);
    if (parent) item = parent as Zotero.Item;
  }

  const added: string[] = [];
  const existing: string[] = [];
  for (const tag of tags) {
    if (item.hasTag(tag)) {
      existing.push(tag);
      continue;
    }
    item.addTag(tag, TAG_TYPE_MANUAL);
    added.push(tag);
  }

  // Skip the save entirely when nothing changed, so re-posting the same tags
  // doesn't bump the item version and stir up a sync round-trip.
  if (added.length > 0) await item.saveTx();

  return { itemKey: item.key, added, existing };
}

function registerTagEndpoint(): void {
  Zotero.Server.Endpoints[ENDPOINT_PATH] = TagEndpoint;
}

function unregisterTagEndpoint(): void {
  delete Zotero.Server.Endpoints[ENDPOINT_PATH];
}
