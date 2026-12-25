import { isElementVisible } from "../../utils/window";
import {
  editorInternalsReady,
  getEditorInstances,
  getEditorPopup,
  getEditorWindow,
  isEditorAlive,
} from "./adapter";

export { getActiveEditor };

/**
 * The editor of the note the user is in: the one with the cursor, or else one
 * that is on screen. Zotero's list also holds the notes of background tabs, in
 * no useful order, so its first entry can be any note opened earlier.
 */
function getActiveEditor(): Zotero.EditorInstance | undefined {
  const visible = getEditorInstances().filter(
    (editor) =>
      isEditorAlive(editor) && editorInternalsReady(editor) && isShown(editor),
  );
  return visible.find(hasCursor) ?? visible[0];
}

function isShown(editor: Zotero.EditorInstance) {
  try {
    return isElementVisible(
      getEditorPopup(editor)?.closest("note-editor") ?? null,
    );
  } catch (e) {
    return false;
  }
}

function hasCursor(editor: Zotero.EditorInstance) {
  try {
    return getEditorWindow(editor).document.hasFocus();
  } catch (e) {
    return false;
  }
}
