/**
 * Regression tests for the sync findings of the 2026-11-11 audit, run against
 * the real sync loop, importer and exporter with an in-memory disk: export
 * races (M2), vanished files (M3), front matter and image URLs (L13), external
 * images (L3), disk and hash work per pass (L10), and the decisions (L9/L15).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join, posix } from "node:path";

const require = createRequire(import.meta.url);
const BUNDLES = fileURLToPath(new URL("../.bundles", import.meta.url));
const load = (name) => require(join(BUNDLES, `${name}.cjs`));

const md5 = (s) => createHash("md5").update(s).digest("hex");
const OLD = Date.now() - 600000;

let files; // path -> { text, mtime }
let records; // note id -> SyncStatus
let note;
let counts;
let onConvert; // runs while the exporter is converting
const prefs = {};

const read = (path) => {
  const file = files.get(path);
  if (!file) throw new Error(`no such file: ${path}`);
  return file;
};
const write = (path, text, mtime = OLD) => files.set(path, { text, mtime });

globalThis.ztoolkit = { log() {} };
globalThis.PathUtils = {
  split: (p) => ["/", ...p.split("/").filter(Boolean)],
  isAbsolute: posix.isAbsolute,
  parent: (p) => (p === "/" ? null : posix.dirname(p)),
};
globalThis.IOUtils = {
  makeDirectory: async () => {},
  exists: async (p) => files.has(p),
  stat: async (p) => {
    counts.stat += 1;
    return { lastModified: read(p).mtime };
  },
};
globalThis.Zotero = {
  isWin: false,
  getMainWindow: () => undefined,
  Prefs: { get: (k) => prefs[k.replace(/^.*EnhancedNotes\./, "")] },
  File: {
    normalizeToUnix: (p) => p,
    getContentsAsync: async (p) => read(p).text,
    putContentsAsync: async (p, text) => write(p, text),
  },
  Utilities: {
    Internal: {
      md5: (s) => {
        counts.md5 += 1;
        return md5(s);
      },
    },
  },
  Notes: {},
  Date: { sqlToDate: () => new Date(0) },
  Items: { get: (id) => (Array.isArray(id) ? [note] : note) },
};

const api = load("syncApi");
const { syncMDBatch } = load("exportMarkdown");
const { fromMD } = load("importMarkdown");
const { callSyncing } = load("syncHooks");
const C = load("compare");

const wrap = (inner) => `<div data-schema-version="9">${inner}</div>`;
const FILE = "/v/a.md";
const fileText = (body) => `---\nversion: 1\n---\n${body}`;

globalThis.addon = {
  data: {
    alive: true,
    env: "test",
    hint: { silent: true },
    sync: {
      data: {
        getValue: (k) => records.get(k),
        setValue: (k, v) => records.set(k, v),
        hasKey: (k) => records.has(k),
        getKeys: () => [...records.keys()],
      },
    },
  },
  hooks: {
    onShowSyncDiff: async () => {
      counts.diff += 1;
    },
  },
  api: {
    sync: { ...api, getSyncNoteIds: async () => [1] },
    $export: { syncMDBatch },
    $import: { fromMD },
    convert: {
      // Plain-text stand-ins: a note's inner HTML is its Markdown body.
      note2md: async (item) => {
        const body = item.getNote().replace(/^<div[^>]*>|<\/div>$/g, "");
        await onConvert?.();
        return fileText(body);
      },
      md2note: async (status) => status.content.trim(),
    },
  },
};

/** One synced note whose sides both hold `body`. */
function reset(body = "base") {
  files = new Map();
  counts = { stat: 0, md5: 0, diff: 0 };
  onConvert = undefined;
  let html = wrap(body);
  note = {
    id: 1,
    key: "KEY",
    version: 1,
    saves: 0,
    isNote: () => true,
    getNote: () => html,
    setNote: (h) => (html = h),
    saveTx: async () => (note.saves += 1),
  };
  write(FILE, fileText(body));
  const baseMd = api.getMDStatusFromContent(fileText(body)).content;
  records = new Map([
    [
      "1",
      {
        path: "/v",
        filename: "a.md",
        itemID: 1,
        md5: md5(baseMd),
        noteMd5: md5(html),
        lastsync: 1,
        mdModified: OLD,
        baseMd,
      },
    ],
  ]);
}

test("a note edit is exported, and a file edit is imported", async () => {
  reset();
  note.setNote(wrap("from zotero"));
  await callSyncing([note]);
  assert.equal(read(FILE).text, fileText("from zotero"));

  reset();
  write(FILE, fileText("from obsidian"), OLD + 1);
  await callSyncing([note]);
  assert.equal(note.getNote(), wrap("from obsidian"));
});

/** A sync the user started; returns the final line of the progress window. */
async function manualSync() {
  let line;
  ztoolkit.ProgressWindow = class {
    createLine() {
      return this;
    }
    show() {
      return this;
    }
    changeLine({ text }) {
      line = text;
    }
    startCloseTimer() {}
  };
  addon.data.locale = {
    current: { formatMessagesSync: ([{ id }]) => [{ value: id }] },
  };
  await callSyncing([note], { quiet: false, skipActive: false });
  return line;
}

test("a manual sync imports a just-saved file without writing to it", async () => {
  reset();
  // The converter would tidy this up on the way back out.
  const text = fileText("from obsidian  \n\n");
  const now = Date.now();
  write(FILE, text, now);
  addon.api.convert.note2md = (
    (original) =>
    async (...args) => {
      counts.exports = (counts.exports ?? 0) + 1;
      return original(...args);
    }
  )(addon.api.convert.note2md);

  await callSyncing([note]); // automatic: still waits
  assert.equal(note.getNote(), wrap("base"));

  assert.doesNotMatch(await manualSync(), /skipped/);
  assert.equal(note.getNote(), wrap("from obsidian"));
  assert.deepEqual(read(FILE), { text, mtime: now });
  assert.equal(counts.exports, undefined);

  // Both sides now agree, also once the file is no longer fresh.
  files.get(FILE).mtime = OLD + 1;
  await callSyncing([note]);
  assert.equal(note.saves, 1);
  assert.equal(read(FILE).text, text);

  // Later edits on either side go the right way, without a conflict.
  write(FILE, fileText("again"), Date.now());
  await manualSync();
  assert.equal(note.getNote(), wrap("again"));
  files.get(FILE).mtime = OLD + 2;
  note.setNote(wrap("zotero edit"));
  await callSyncing([note]);
  assert.equal(read(FILE).text, fileText("zotero edit"));
  assert.equal(counts.diff, 0);
});

test("a save made during a manual import is picked up by the next one", async () => {
  reset();
  write(FILE, fileText("one"), Date.now());
  const md2note = addon.api.convert.md2note;
  addon.api.convert.md2note = async (status) => {
    write(FILE, fileText("two"), Date.now() + 1);
    return md2note(status);
  };
  try {
    await manualSync();
  } finally {
    addon.api.convert.md2note = md2note;
  }
  assert.equal(note.getNote(), wrap("one"));
  await manualSync();
  assert.equal(note.getNote(), wrap("two"));
  assert.equal(counts.diff, 0);
});

test("a manual sync does not export to, or merge into, a just-saved file", async () => {
  for (const body of ["base", "from obsidian"]) {
    reset();
    const now = Date.now();
    write(FILE, fileText(body), now);
    note.setNote(wrap("from zotero"));
    assert.match(
      await manualSync(),
      /\] 1 skipped \(file changed seconds ago\)$/,
    );
    assert.equal(note.getNote(), wrap("from zotero"));
    assert.deepEqual(read(FILE), { text: fileText(body), mtime: now });
    assert.equal(counts.diff, 0);
  }
});

test("M2: a save during the conversion is not overwritten or baselined", async () => {
  reset();
  note.setNote(wrap("from zotero"));
  const before = records.get("1");
  onConvert = () => write(FILE, fileText("from obsidian"), OLD + 1);
  await callSyncing([note]);
  assert.equal(read(FILE).text, fileText("from obsidian"));
  assert.deepEqual(records.get("1"), before);
});

test("M2: a save between the compare and the export is kept", async () => {
  reset();
  note.setNote(wrap("from zotero"));
  write(FILE, fileText("newer"));
  const seen = api.getMDStatusFromContent(fileText("base")).content;
  await syncMDBatch("/v", [1], undefined, { 1: seen });
  assert.equal(read(FILE).text, fileText("newer"));
});

test("M2: a file that appears during a first export is kept", async () => {
  reset();
  files.delete(FILE);
  onConvert = () => write(FILE, "mine");
  await syncMDBatch("/v", [1], undefined, { 1: null });
  assert.equal(read(FILE).text, "mine");
});

test("M2: a note edit during the conversion still counts as unsynced", async () => {
  reset();
  note.setNote(wrap("one"));
  onConvert = () => note.setNote(wrap("two"));
  await syncMDBatch("/v", [1]);
  assert.equal(read(FILE).text, fileText("one"));
  assert.equal(records.get("1").noteMd5, md5(wrap("one")));
});

test("M3: importing a missing file leaves the note alone", async () => {
  reset();
  files.delete(FILE);
  assert.equal(
    await fromMD(FILE, { noteId: 1, ignoreVersion: true }),
    undefined,
  );
  assert.equal(note.getNote(), wrap("base"));
  assert.equal(note.saves, 0);
});

test("M3: a file renamed after the compare is imported from its new name", async () => {
  reset();
  write(FILE, fileText("edited"), OLD + 1);
  const isSyncNote = addon.api.sync.isSyncNote;
  let calls = 0;
  addon.api.sync.isSyncNote = (id) => {
    // The second check in a pass comes right before the import.
    if (++calls === 2) {
      files.set("/v/b.md", read(FILE));
      files.delete(FILE);
      records.set("1", { ...records.get("1"), filename: "b.md" });
    }
    return isSyncNote(id);
  };
  try {
    await callSyncing([note]);
  } finally {
    addon.api.sync.isSyncNote = isSyncNote;
  }
  assert.equal(note.getNote(), wrap("edited"));
  assert.equal(files.has(FILE), false);
});

test("L10: an unchanged note costs one stat, and its hash is cached", async () => {
  reset();
  await callSyncing([note]);
  assert.equal(counts.stat, 1);
  counts.md5 = 0;
  await callSyncing([note]);
  assert.equal(counts.md5, 0);
  note.setNote(wrap("changed"));
  await callSyncing([note]);
  assert.equal(read(FILE).text, fileText("changed"));
});

test("L13: empty or scalar front matter is an empty object, not a missing file", () => {
  for (const yaml of ["", "hello", "- a"]) {
    const status = api.getMDStatusFromContent(`---\n${yaml}\n---\nbody`);
    assert.deepEqual(status.meta, {}, yaml);
    assert.equal(status.content, "\nbody");
  }
});

test("L13: a stray % in an image URL does not abort the conversion", async () => {
  const E = load("convert");
  const html = E.rehype2note(
    await E.remark2rehype(E.md2remark("![](50% done.png)\n\ntext")),
  );
  assert.match(html, /src="50%25%20done\.png"/);
  assert.match(html, /text/);
});

test("L15: compare results", () => {
  const { SyncCode, compareSides } = C;
  const base = { md5: "f", noteMd5: "n", lastsync: 1 };
  const compare = (file, noteSide, baseline = base) =>
    compareSides(
      baseline,
      { meta: { version: 1 }, md5: "f", ...file },
      { md5: "n", version: 9, ...noteSide },
    );
  // A trailing `version` alone is not a change.
  assert.equal(compare({}, {}), SyncCode.UpToDate);
  assert.equal(compare({ md5: "x" }, {}), SyncCode.MDAhead);
  assert.equal(compare({}, { md5: "x" }), SyncCode.NoteAhead);
  assert.equal(compare({ md5: "x" }, { md5: "x" }), SyncCode.NeedDiff);
  assert.equal(compare({ meta: {} }, {}), SyncCode.NeedDiff);
  // A deleted file is not recreated; a first export creates it.
  assert.equal(compare({ meta: null }, {}), SyncCode.UpToDate);
  assert.equal(
    compare({ meta: null }, {}, { ...base, lastsync: 0 }),
    SyncCode.NoteAhead,
  );
});

test("L15: the focused note is protected, and fresh files are left alone", () => {
  const { SyncCode, decideAction, isRecentEdit, isFastUpToDate } = C;
  const decide = (code, focused, idle) =>
    decideAction(code, focused, () => idle);
  assert.equal(decide(SyncCode.MDAhead, true, false), "defer");
  assert.equal(decide(SyncCode.MDAhead, true, true), "import");
  assert.equal(decide(SyncCode.NoteAhead, true, true), "defer");
  assert.equal(decide(SyncCode.NeedDiff, true, true), "defer");
  assert.equal(decide(SyncCode.NeedDiff, false, false), "merge");

  assert.equal(isRecentEdit(95_000, 15, 100_000), true);
  assert.equal(isRecentEdit(80_000, 15, 100_000), false);
  assert.equal(isRecentEdit(101_000, 15, 100_000), false);
  assert.equal(isRecentEdit(99_000, 0, 100_000), false);
  assert.equal(isRecentEdit(undefined, 15, 100_000), false);

  const base = { mdModified: 5, noteMd5: "n" };
  assert.equal(
    isFastUpToDate(5, () => "n", base),
    true,
  );
  assert.equal(
    isFastUpToDate(6, () => "n", base),
    false,
  );
  assert.equal(
    isFastUpToDate(5, () => "x", base),
    false,
  );
  assert.equal(
    isFastUpToDate(undefined, () => "n", { noteMd5: "n" }),
    false,
  );
});

test("L3: automatic imports do not fetch remote or out-of-vault images", async () => {
  reset();
  const handlers = load("convert");
  globalThis.Worker = class {
    addEventListener(type, listener) {
      if (type === "message") this.listener = listener;
    }
    removeEventListener() {}
    terminate() {}
    async postMessage({ kind, id, name, args }) {
      const result = name === "_ping" ? null : await handlers[name](...args);
      this.listener({ data: { kind, id, ok: true, result } });
    }
  };
  const fetched = [];
  Zotero.HTTP = {
    request: async (_method, url) => {
      fetched.push(url);
      throw new Error("offline");
    },
  };
  Zotero.File.getBinaryContentsAsync = async (path) => {
    fetched.push(path);
    return "";
  };
  Zotero.Attachments = { importEmbeddedImage: async () => ({ key: "IMG" }) };
  const getItems = Zotero.Items.get;
  Zotero.Items.get = () => [];
  note.getAttachments = () => [];
  for (const path of ["/vault/.obsidian", "/vault/img/in.png", "/out.png"])
    write(path, "");

  const { md2note } = load("utilsConvert");
  const content = [
    "![](https://e.com/r.png)",
    "![](/out.png)",
    "![](../../out.png)",
    "![](../img/in.png)",
  ].join("\n\n");
  const run = async (automatic) => {
    fetched.length = 0;
    const html = await md2note({ content, filedir: "/vault/notes" }, note, {
      isImport: true,
      automatic,
    });
    return { html, fetched: [...fetched] };
  };
  try {
    const gated = await run(true);
    assert.deepEqual(gated.fetched, ["/vault/img/in.png"]);
    // A skipped image keeps its source, so the next export doesn't lose it.
    assert.match(gated.html, /src="https:\/\/e\.com\/r\.png"/);
    assert.match(gated.html, /src="\/out\.png"/);

    const everything = [
      "https://e.com/r.png",
      "/out.png",
      "/out.png",
      "/vault/img/in.png",
    ];
    assert.deepEqual((await run(false)).fetched, everything);
    prefs["sync.importExternalImages"] = true;
    assert.deepEqual((await run(true)).fetched, everything);
  } finally {
    delete prefs["sync.importExternalImages"];
    Zotero.Items.get = getItems;
  }
});
