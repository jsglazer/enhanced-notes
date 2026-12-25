/** The Link Creator must act on the note the user is in, not the first loaded. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { getActiveEditor } = require(
  fileURLToPath(new URL("../.bundles/activeEditor.cjs", import.meta.url)),
);

globalThis.Components = { utils: { isDeadWrapper: (w) => !!w?.dead } };

function editor(id, { shown = false, cursor = false, dead = false } = {}) {
  const element = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 2, height: 2 }),
    contains: (other) => other === element,
  };
  element.ownerDocument = { elementFromPoint: () => (shown ? element : null) };
  return {
    _item: { id },
    _popup: { closest: () => element },
    _iframeWindow: { dead, document: { hasFocus: () => cursor } },
  };
}

const active = (...editors) => {
  globalThis.Zotero = { Notes: { _editorInstances: editors } };
  return getActiveEditor()?._item.id;
};

test("the note with the cursor wins, then any note on screen", () => {
  assert.equal(
    active(
      editor(1),
      editor(2, { shown: true }),
      editor(3, { shown: true, cursor: true }),
    ),
    3,
  );
  assert.equal(active(editor(1), editor(2, { shown: true })), 2);
});

test("hidden and closed notes are never used", () => {
  assert.equal(active(editor(1), editor(2, { cursor: true })), undefined);
  assert.equal(active(editor(1, { shown: true, dead: true })), undefined);
  assert.equal(active(), undefined);
});
