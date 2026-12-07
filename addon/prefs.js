pref("__prefsPrefix__.syncNoteIds", "");
pref("__prefsPrefix__.syncPeriodSeconds", 30);
pref("__prefsPrefix__.syncAttachmentFolder", "attachments");
pref("__prefsPrefix__.sync.autoSyncLinkedNotes", false);
// Run the auto-sync timer even when Zotero is NOT focused, so external (e.g.
// Obsidian) edits to synced .md files propagate live. Conflicts are deferred
// (no modal) while unfocused. Off = old focus-only behavior.
pref("__prefsPrefix__.sync.background", true);
// U23: leave a note alone entirely — no import AND no export — while its .md is
// being actively edited somewhere else. Obsidian autosaves every couple of
// seconds as you type; an export landing in that window makes Obsidian reload
// the open note (cursor jumps to the top) and, worse, its automatic merge can
// misplace the keystrokes you were in the middle of typing. Measured from the
// file's mtime. 0 disables the guard.
pref("__prefsPrefix__.sync.externalEditQuietSeconds", 15);

// Let syncing (not imports you start yourself) download remote images and read
// images from outside the vault. Off, such an image stays a plain link.
pref("__prefsPrefix__.sync.importExternalImages", false);

// Local HTTP endpoints (/enhanced-notes/link, /enhanced-notes/tag).
// Optional shared secret: when set, callers must send it in the
// X-Enhanced-Notes-Token header.
pref("__prefsPrefix__.server.token", "");
// Extra folders /link accepts files from, separated by ";". Folders that
// already hold a synced note are always accepted.
pref("__prefsPrefix__.server.linkFolders", "");

pref("__prefsPrefix__.autoAnnotation", false);

pref("__prefsPrefix__.insertLinkPosition", "end");

pref("__prefsPrefix__.workspace.outline.expandLevel", 2);
pref("__prefsPrefix__.workspace.outline.keepLinks", true);

pref("__prefsPrefix__.editor.noteLinkPreviewType", "hover");
pref("__prefsPrefix__.editor.useMagicKey", true);
pref("__prefsPrefix__.editor.useMagicKeyShortcut", true);
pref("__prefsPrefix__.editor.useMarkdownPaste", true);
pref("__prefsPrefix__.editor.pinTableLeft", true);
pref("__prefsPrefix__.editor.pinTableTop", true);
// Appended after the plugin's own editor.css, so it can override anything there.
pref("__prefsPrefix__.editor.customCSS", "");
pref("__prefsPrefix__.editor.readableWidth", false);
pref("__prefsPrefix__.editor.headingCollapse", true);
pref("__prefsPrefix__.editor.codeHighlight", true);
pref("__prefsPrefix__.editor.callouts", true);
pref("__prefsPrefix__.editor.markdownInputRules", true);
pref("__prefsPrefix__.editor.mathPreview", true);

pref("__prefsPrefix__.exportNotes.takeover", true);

pref("__prefsPrefix__.annotationNote.enableTagSync", true);
pref("__prefsPrefix__.annotationNote.enableCreateNoteButton", true);

// Native annotation color labels (replaces the Highlight Descriptions plugin).
// Empty = no label for that color. Keyed by lowercase hex (no '#').
pref("__prefsPrefix__.annotationColorLabel.ffd400", "");
pref("__prefsPrefix__.annotationColorLabel.ff6666", "");
pref("__prefsPrefix__.annotationColorLabel.5fb236", "");
pref("__prefsPrefix__.annotationColorLabel.2ea8e5", "");
pref("__prefsPrefix__.annotationColorLabel.a28ae5", "");
pref("__prefsPrefix__.annotationColorLabel.e56eee", "");
pref("__prefsPrefix__.annotationColorLabel.f19837", "");
pref("__prefsPrefix__.annotationColorLabel.aaaaaa", "");

// Section order for `{% annotations grouped %}` — comma-separated color labels.
// Labels not listed are appended after these (in encounter order); unlabeled
// annotations go in a trailing "Other" section.
pref(
  "__prefsPrefix__.annotationSectionOrder",
  "Background,Key,Argument,Error,Source,Data,Definition,Nav",
);

// Settings sync (Update018) — carries the plugin's prefs between computers
// inside a Zotero note, replicated by Zotero's own data sync. Opt-in, because
// enabling it creates an item in the user's library.
pref("__prefsPrefix__.settingsSync.enabled", false);
// Machine-local bookkeeping; both are excluded from the synced payload.
pref("__prefsPrefix__.settingsSync.machineId", "");
pref("__prefsPrefix__.settingsSync.lastSeen", "");
